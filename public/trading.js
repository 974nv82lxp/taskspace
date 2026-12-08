import { getFeedStatus, getMarketConnectionStatus } from "./market-connection.js";

(() => {
    "use strict";

    const $ = (id) => document.getElementById(id);

    const state = {
        symbol: "AAPL",
        watchlist: [],
        range: "6M",
        interval: "1d",
        currency: "USD",
        history: [],
        intradayHistory: [],
        requestId: 0,
        intradayRequestId: 0,
        liveRefreshTimer: null,
        liveRefreshInFlight: false,
        lastDailyRefreshAt: 0,
        liveQuote: null,
        marketMonitor: {
            quote: { updatedAt: 0, failures: 0, error: "" },
            daily: { updatedAt: 0, failures: 0, error: "" },
            intraday: { updatedAt: 0, failures: 0, error: "" },
            lastSuccessAt: 0,
            consecutiveFailures: 0
        },
        priceChart: null,
        volumeChart: null,
        candleSeries: null,
        volumeSeries: null,
        resizeObserver: null
    };

    const elements = {
        searchForm: $("trading-search-form"),
        symbolInput: $("trading-symbol-input"),
        searchButton: $("trading-search-button"),
        refreshButton: $("trading-refresh-button"),
        watchlist: $("trading-watchlist"),
        watchlistAddForm: $("watchlist-add-form"),
        watchlistSymbolInput: $("watchlist-symbol-input"),
        watchlistAddButton: $("watchlist-add-button"),
        watchlistStatus: $("watchlist-status"),
        priceChart: $("trading-price-chart"),
        volumeChart: $("trading-volume-chart"),
        chartStatus: $("trading-chart-status"),
        rangeControls: document.querySelector(".chart-range-controls")
    };

    function setText(id, value) {
        const element = $(id);
        if (element) element.textContent = value ?? "—";
    }

    function number(value) {
        return typeof value === "number" && Number.isFinite(value)
            ? value
            : null;
    }

    function formatPrice(value, currency = "USD") {
        const amount = number(value);
        if (amount === null) return "—";

        try {
            return new Intl.NumberFormat(undefined, {
                style: "currency",
                currency,
                maximumFractionDigits: 2
            }).format(amount);
        } catch {
            return amount.toFixed(2);
        }
    }

    function formatNumber(value, digits = 2) {
        const amount = number(value);
        return amount === null
            ? "—"
            : new Intl.NumberFormat(undefined, {
                maximumFractionDigits: digits
            }).format(amount);
    }

    function formatPercent(value) {
        const amount = number(value);
        if (amount === null) return "—";
        return `${amount > 0 ? "+" : ""}${amount.toFixed(2)}%`;
    }

    function formatCompact(value) {
        const amount = number(value);
        if (amount === null) return "—";

        return new Intl.NumberFormat(undefined, {
            notation: "compact",
            maximumFractionDigits: 2
        }).format(amount);
    }

    function formatTimestamp(value) {
        if (!value) return "—";

        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return "—";

        return date.toLocaleString();
    }

    function setStatus(message, type = "normal") {
        if (elements.chartStatus) {
            elements.chartStatus.textContent = message;
            elements.chartStatus.dataset.state = type;
        }
    }

    function setLoading(loading) {
        if (elements.refreshButton) {
            elements.refreshButton.disabled = loading;
            elements.refreshButton.textContent = loading
                ? "Loading..."
                : "Refresh data";
        }

        if (elements.searchButton) {
            elements.searchButton.disabled = loading;
        }
    }

    function setBadge(message, type = "normal") {
        const badge = $("trading-data-badge");
        if (!badge) return;

        badge.textContent = message;
        badge.dataset.state = type;
    }

    function renderMarketMonitor() {
        const monitor = state.marketMonitor;
        const now = Date.now();

        const items = [
            {
                key: "quote",
                valueId: "market-quote-value",
                updatedId: "market-quote-updated",
                staleAfter: 90000
            },
            {
                key: "daily",
                valueId: "market-daily-value",
                updatedId: "market-daily-updated",
                staleAfter: 10 * 60 * 1000
            },
            {
                key: "intraday",
                valueId: "market-intraday-value",
                updatedId: "market-intraday-updated",
                staleAfter: 90000
            }
        ];

        for (const item of items) {
            const inUse = item.key === "quote" ||
                (state.interval === "1d" && item.key === "daily") ||
                (state.interval !== "1d" && item.key === "intraday");

            const data = monitor[item.key];

            if (!inUse) {
                setText(item.valueId, "Not in use");
                setText(item.updatedId, "Not required for selected interval");
                continue;
            }

            const label = getFeedStatus(data, item.staleAfter, now);

            setText(item.valueId, label);

            setText(
                item.updatedId,
                data.updatedAt
                    ? `Last success ${new Date(data.updatedAt).toLocaleTimeString()}${data.error ? ` · Error: ${data.error}` : ""}`
                    : (data.error ? `Error: ${data.error}` : "No successful update yet")
            );
        }

        const connectionStatus = getMarketConnectionStatus(monitor, now, state.interval);

        setText("market-connection-value", connectionStatus.label);
        setText("market-session-status", connectionStatus.label);

        const indicator = $("market-status-indicator");
        if (indicator) {
            indicator.dataset.state = connectionStatus.state;
        }
    }
    function recordMarketSuccess(type) {
        const item = state.marketMonitor[type];
        if (!item) return;

        item.updatedAt = Date.now();
        item.failures = 0;
        item.error = "";

        state.marketMonitor.lastSuccessAt = item.updatedAt;
        state.marketMonitor.consecutiveFailures = 0;

        renderMarketMonitor();
    }

    function recordMarketFailure(type, error) {
        const item = state.marketMonitor[type];
        if (!item) return;

        item.failures += 1;
        item.error = String(error?.message || error || "Unknown error").replace(/\s+/g, " ").slice(0, 120);
        state.marketMonitor.consecutiveFailures += 1;

        renderMarketMonitor();
    }

    function setWatchlistStatus(message, type = "normal") {
        if (!elements.watchlistStatus) return;

        elements.watchlistStatus.textContent = message;
        elements.watchlistStatus.dataset.state = type;
    }

    function updateWatchlist() {
        if (!elements.watchlist) return;

        elements.watchlist.querySelectorAll(".watchlist-symbol[data-symbol]").forEach((button) => {
            const active = button.dataset.symbol === state.symbol;
            button.classList.toggle("active", active);
            button.setAttribute("aria-pressed", String(active));
        });
    }

    function renderWatchlist() {
        if (!elements.watchlist) return;

        elements.watchlist.replaceChildren();

        if (!state.watchlist.length) {
            const empty = document.createElement("p");
            empty.className = "watchlist-empty";
            empty.textContent = "Your watchlist is empty. Add a ticker above.";
            elements.watchlist.append(empty);
            return;
        }

        state.watchlist.forEach(({ symbol }) => {
            const row = document.createElement("div");
            row.className = "watchlist-row";

            const selectButton = document.createElement("button");
            selectButton.type = "button";
            selectButton.className = "watchlist-symbol";
            selectButton.dataset.symbol = symbol;
            selectButton.setAttribute("aria-pressed", String(symbol === state.symbol));

            const ticker = document.createElement("span");
            ticker.textContent = symbol;

            const description = document.createElement("small");
            description.textContent = "Saved symbol";

            selectButton.append(ticker, description);

            const removeButton = document.createElement("button");
            removeButton.type = "button";
            removeButton.className = "watchlist-remove";
            removeButton.dataset.action = "remove";
            removeButton.dataset.symbol = symbol;
            removeButton.textContent = "×";
            removeButton.setAttribute("aria-label", `Remove ${symbol} from watchlist`);
            removeButton.title = `Remove ${symbol}`;

            row.append(selectButton, removeButton);
            elements.watchlist.append(row);
        });

        updateWatchlist();
    }

    async function loadWatchlist() {
        try {
            const response = await fetch("/api/stocks/watchlist", {
                method: "GET",
                credentials: "same-origin",
                headers: { Accept: "application/json" }
            });

            const payload = await response.json().catch(() => ({}));

            if (!response.ok) {
                throw new Error(payload.error || `Unable to load watchlist (${response.status}).`);
            }

            state.watchlist = Array.isArray(payload.watchlist)
                ? payload.watchlist.filter((item) =>
                    item && typeof item.symbol === "string"
                )
                : [];

            renderWatchlist();
            setWatchlistStatus(
                `${state.watchlist.length} saved symbol${state.watchlist.length === 1 ? "" : "s"}`,
                "success"
            );
        } catch (error) {
            setWatchlistStatus(
                error instanceof Error ? error.message : "Unable to load your watchlist.",
                "error"
            );
        }
    }

    async function addWatchlistSymbol(value) {
        const symbol = String(value || "").trim().toUpperCase();

        if (!/^[A-Z0-9.^_-]{1,20}$/.test(symbol)) {
            setWatchlistStatus("Enter a valid ticker symbol.", "error");
            return;
        }

        if (elements.watchlistAddButton) {
            elements.watchlistAddButton.disabled = true;
        }

        try {
            const response = await fetch("/api/stocks/watchlist", {
                method: "POST",
                credentials: "same-origin",
                headers: {
                    Accept: "application/json",
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({ symbol })
            });

            const payload = await response.json().catch(() => ({}));

            if (!response.ok) {
                throw new Error(payload.error || `Unable to save symbol (${response.status}).`);
            }

            state.watchlist = Array.isArray(payload.watchlist)
                ? payload.watchlist.filter((item) =>
                    item && typeof item.symbol === "string"
                )
                : state.watchlist;

            renderWatchlist();

            if (elements.watchlistSymbolInput) {
                elements.watchlistSymbolInput.value = "";
            }

            setWatchlistStatus(`${symbol} saved to your watchlist.`, "success");
        } catch (error) {
            setWatchlistStatus(
                error instanceof Error ? error.message : "Unable to save this symbol.",
                "error"
            );
        } finally {
            if (elements.watchlistAddButton) {
                elements.watchlistAddButton.disabled = false;
            }
        }
    }

    async function removeWatchlistSymbol(symbol) {
        const normalized = String(symbol || "").trim().toUpperCase();

        if (!/^[A-Z0-9.^_-]{1,20}$/.test(normalized)) return;

        try {
            const response = await fetch(
                `/api/stocks/watchlist/${encodeURIComponent(normalized)}`,
                {
                    method: "DELETE",
                    credentials: "same-origin",
                    headers: { Accept: "application/json" }
                }
            );

            const payload = await response.json().catch(() => ({}));

            if (!response.ok) {
                throw new Error(payload.error || `Unable to remove symbol (${response.status}).`);
            }

            state.watchlist = Array.isArray(payload.watchlist)
                ? payload.watchlist.filter((item) =>
                    item && typeof item.symbol === "string"
                )
                : state.watchlist.filter((item) => item.symbol !== normalized);

            renderWatchlist();
            setWatchlistStatus(`${normalized} removed from your watchlist.`, "success");
        } catch (error) {
            setWatchlistStatus(
                error instanceof Error ? error.message : "Unable to remove this symbol.",
                "error"
            );
        }
    }

    function createCharts() {
        if (
            !window.LightweightCharts ||
            !elements.priceChart ||
            !elements.volumeChart
        ) {
            setStatus("Chart library or chart container is unavailable.", "error");
            return false;
        }

        const charts = window.LightweightCharts;

        if (
            typeof charts.createChart !== "function" ||
            !charts.CandlestickSeries ||
            !charts.HistogramSeries
        ) {
            setStatus("The installed chart library is not compatible.", "error");
            return false;
        }

        const commonOptions = {
            layout: {
                background: {
                    type: charts.ColorType.Solid,
                    color: "#101722"
                },
                textColor: "#a9b6c8",
                fontFamily: "Inter, system-ui, sans-serif"
            },
            grid: {
                vertLines: { color: "#202c3b" },
                horzLines: { color: "#202c3b" }
            },
            crosshair: {
                mode: charts.CrosshairMode.Normal
            },
            rightPriceScale: {
                borderColor: "#344154"
            },
            timeScale: {
                borderColor: "#344154",
                timeVisible: false
            },
            localization: {
                locale: undefined
            }
        };

        state.priceChart = charts.createChart(elements.priceChart, {
            ...commonOptions,
            width: elements.priceChart.clientWidth,
            height: elements.priceChart.clientHeight || 390
        });

        state.candleSeries = state.priceChart.addSeries(
            charts.CandlestickSeries,
            {
                upColor: "#20b98a",
                downColor: "#ef5b68",
                borderUpColor: "#20b98a",
                borderDownColor: "#ef5b68",
                wickUpColor: "#20b98a",
                wickDownColor: "#ef5b68",
                priceLineVisible: true
            }
        );

        state.volumeChart = charts.createChart(elements.volumeChart, {
            ...commonOptions,
            width: elements.volumeChart.clientWidth,
            height: elements.volumeChart.clientHeight || 115,
            rightPriceScale: {
                borderColor: "#344154",
                scaleMargins: {
                    top: 0.1,
                    bottom: 0
                }
            },
            timeScale: {
                borderColor: "#344154",
                visible: true,
                timeVisible: false
            }
        });

        state.volumeSeries = state.volumeChart.addSeries(
            charts.HistogramSeries,
            {
                priceFormat: { type: "volume" },
                priceScaleId: "",
                lastValueVisible: false,
                priceLineVisible: false
            }
        );

        state.priceChart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
            if (range && state.volumeChart) {
                state.volumeChart.timeScale().setVisibleLogicalRange(range);
            }
        });

        state.volumeChart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
            if (range && state.priceChart) {
                state.priceChart.timeScale().setVisibleLogicalRange(range);
            }
        });

        if (typeof ResizeObserver !== "undefined") {
            state.resizeObserver = new ResizeObserver(() => {
                resizeCharts();
            });

            state.resizeObserver.observe(elements.priceChart);
            state.resizeObserver.observe(elements.volumeChart);
        }

        return true;
    }

    function resizeCharts() {
        if (state.priceChart && elements.priceChart) {
            state.priceChart.applyOptions({
                width: elements.priceChart.clientWidth,
                height: elements.priceChart.clientHeight || 390
            });
        }

        if (state.volumeChart && elements.volumeChart) {
            state.volumeChart.applyOptions({
                width: elements.volumeChart.clientWidth,
                height: elements.volumeChart.clientHeight || 115
            });
        }
    }

    function getFilteredHistory() {
        const history = state.history;
        if (!history.length) return [];

        if (state.range === "ALL") return history;

        const months = {
            "1M": 1,
            "3M": 3,
            "6M": 6,
            "1Y": 12
        }[state.range];

        if (!months) return history;

        const cutoff = new Date();
        cutoff.setUTCMonth(cutoff.getUTCMonth() - months);
        const cutoffDate = cutoff.toISOString().slice(0, 10);

        return history.filter((item) => item.date >= cutoffDate);
    }

    function renderCharts(options = {}) {
        if (!state.candleSeries || !state.volumeSeries) return;

        const preserveViewport = options.preserveViewport === true;
        const visibleRange = preserveViewport
            ? state.priceChart.timeScale().getVisibleLogicalRange()
            : null;

        if (elements.rangeControls) {
            elements.rangeControls.hidden = state.interval !== "1d";
        }

        if (state.interval === "1d") {
            setText("chart-symbol-label", `${state.symbol} · Daily candles`);

            const filtered = getFilteredHistory();

            if (!filtered.length) {
                state.candleSeries.setData([]);
                state.volumeSeries.setData([]);
                setStatus(
                    state.history.length
                        ? "No candles are available in this date range."
                        : "Historical candle data is unavailable for this symbol.",
                    "warning"
                );
                setText("trading-volume-value", "—");
                return;
            }

            const candles = filtered.map((item) => ({
                time: item.date,
                open: item.open,
                high: item.high,
                low: item.low,
                close: item.close
            }));

            const volumes = filtered.map((item) => ({
                time: item.date,
                value: item.volume,
                color: item.close >= item.open
                    ? "rgba(32,185,138,0.55)"
                    : "rgba(239,91,104,0.55)"
            }));

            state.candleSeries.setData(candles);
            state.volumeSeries.setData(volumes);

            if (visibleRange) {
                state.priceChart.timeScale().setVisibleLogicalRange(visibleRange);
            } else {
                state.priceChart.timeScale().fitContent();
                state.volumeChart.timeScale().fitContent();
            }

            setStatus(
                `${filtered.length} daily candles displayed. Historical data may be delayed.`,
                "normal"
            );

            setText(
                "trading-volume-value",
                formatCompact(filtered[filtered.length - 1].volume)
            );

            return;
        }

        setText(
            "chart-symbol-label",
            `${state.symbol} · ${state.interval} candles`
        );

        const history = state.intradayHistory;

        if (!history.length) {
            state.candleSeries.setData([]);
            state.volumeSeries.setData([]);
            setText("trading-volume-value", "—");
            return;
        }

        const candles = history.map((item) => ({
            time: item.time,
            open: item.open,
            high: item.high,
            low: item.low,
            close: item.close
        }));

        const volumes = history.map((item) => ({
            time: item.time,
            value: item.volume,
            color: item.close >= item.open
                ? "rgba(32,185,138,0.55)"
                : "rgba(239,91,104,0.55)"
        }));

        state.candleSeries.setData(candles);
        state.volumeSeries.setData(volumes);

        if (visibleRange) {
            state.priceChart.timeScale().setVisibleLogicalRange(visibleRange);
        } else {
            state.priceChart.timeScale().fitContent();
            state.volumeChart.timeScale().fitContent();
        }

        setStatus(
            `${history.length.toLocaleString()} ${state.interval} candles displayed. Intraday data may be delayed.`,
            "normal"
        );

        setText(
            "trading-volume-value",
            formatCompact(history[history.length - 1].volume)
        );
    }
    function renderQuote(data) {
        const quote = data.quote || {};
        const company = data.company || {};
        const currency = company.currency || "USD";
        state.currency = currency;

        setText("instrument-name", company.name || data.symbol);
        setText(
            "instrument-description",
            [company.exchange, company.industry, company.country]
                .filter(Boolean)
                .join(" · ") || "Company information unavailable"
        );

        setText("instrument-price", formatPrice(quote.current, currency));
        setText("instrument-currency", currency);

        const change = number(quote.change);
        const changePercent = number(quote.changePercent);

        let changeText = "Change unavailable";
        if (change !== null || changePercent !== null) {
            const sign = change !== null && change > 0 ? "+" : "";
            const amount = change !== null
                ? `${sign}${change.toFixed(2)}`
                : "—";

            changeText = `${amount} (${formatPercent(changePercent)})`;
        }

        setText("instrument-change", changeText);

        const changeElement = $("instrument-change");
        if (changeElement) {
            changeElement.classList.toggle("positive", change > 0);
            changeElement.classList.toggle("negative", change < 0);
        }

        setText("detail-exchange", company.exchange);
        setText("detail-industry", company.industry);
        setText("detail-country", company.country);

        const marketCap = number(company.marketCapitalization);
        setText(
            "detail-market-cap",
            marketCap === null
                ? "—"
                : formatCompact(marketCap * 1000000)
        );

        const fundamentals = data.fundamentals || {};

        setText("detail-52-high", formatPrice(fundamentals.week52High, currency));
        setText("detail-52-low", formatPrice(fundamentals.week52Low, currency));

        setText("quote-timestamp", formatTimestamp(quote.timestamp));
        setText("quote-open", formatPrice(quote.open, currency));
        setText("quote-previous-close", formatPrice(quote.previousClose, currency));
        setText("quote-high", formatPrice(quote.high, currency));
        setText("quote-low", formatPrice(quote.low, currency));

        setText("chart-symbol-label", data.symbol);
    }

    function renderLiveQuote(data) {
        if (!data || data.symbol !== state.symbol || !data.quote) return;

        state.liveQuote = data;

        const quote = data.quote;
        const currency = state.currency || "USD";

        setText("instrument-price", formatPrice(quote.current, currency));

        const change = number(quote.change);
        const changePercent = number(quote.changePercent);

        let changeText = "Change unavailable";
        if (change !== null || changePercent !== null) {
            const sign = change !== null && change > 0 ? "+" : "";
            const amount = change !== null
                ? `${sign}${change.toFixed(2)}`
                : "—";

            changeText = `${amount} (${formatPercent(changePercent)})`;
        }

        setText("instrument-change", changeText);

        const changeElement = $("instrument-change");
        if (changeElement) {
            changeElement.classList.toggle("positive", change > 0);
            changeElement.classList.toggle("negative", change < 0);
        }

        setText("quote-timestamp", formatTimestamp(quote.timestamp));
        setText("quote-open", formatPrice(quote.open, currency));
        setText("quote-previous-close", formatPrice(quote.previousClose, currency));
        setText("quote-high", formatPrice(quote.high, currency));
        setText("quote-low", formatPrice(quote.low, currency));

        if (state.interval === "1d" && state.history.length && quote.timestamp) {
            const quoteDate = new Date(quote.timestamp).toISOString().slice(0, 10);
            const latest = state.history[state.history.length - 1];

            if (latest.date === quoteDate) {
                latest.close = quote.current;

                if (number(quote.high) !== null) {
                    latest.high = Math.max(latest.high, quote.high);
                }

                if (number(quote.low) !== null) {
                    latest.low = Math.min(latest.low, quote.low);
                }

                renderCharts({ preserveViewport: true });
            }
        }

        setText(
            "trading-last-updated",
            `Live quote updated ${new Date().toLocaleTimeString()}`
        );
    }
    function renderIndicators(data) {
        const indicators = data.indicators || {};
        const macd = indicators.macd || {};

        setText("indicator-rsi", formatNumber(indicators.rsi14));
        setText("indicator-sma20", formatPrice(indicators.sma20, data.company?.currency));
        setText("indicator-sma50", formatPrice(indicators.sma50, data.company?.currency));
        setText("indicator-ema20", formatPrice(indicators.ema20, data.company?.currency));
        setText("indicator-macd", formatNumber(macd.macd, 4));
        setText("indicator-signal", formatNumber(macd.signal, 4));
    }

    function renderFundamentals(data) {
        const fundamentals = data.fundamentals || {};

        setText("fundamental-pe", formatNumber(fundamentals.peTTM));
        setText("fundamental-eps", formatNumber(fundamentals.epsTTM));
        setText("fundamental-beta", formatNumber(fundamentals.beta));
        setText("fundamental-roe", formatPercent(fundamentals.roeTTM));
        setText(
            "fundamental-dividend",
            formatPercent(fundamentals.dividendYieldIndicatedAnnual)
        );
    }

    function renderDataStatus(data) {
        const status = data.dataStatus || {};

        setText("trading-quote-source", status.quoteSource || "Unavailable");
        setText("trading-history-source", status.historySource || "Unavailable");
        setText("trading-data-note", status.note || "");

        const historyAvailable = status.historyAvailable === true;

        setBadge(
            historyAvailable ? "Historical data available" : "Limited data",
            historyAvailable ? "success" : "warning"
        );

        setText(
            "market-session-status",
            status.quoteTimestamp
                ? `Quote timestamp: ${formatTimestamp(status.quoteTimestamp)}`
                : "Live quote timestamp unavailable"
        );

        if (!historyAvailable) {
            setStatus(
                status.historyError || "Historical data is currently unavailable.",
                "warning"
            );
        }
    }

    function validateHistory(history) {
        if (!Array.isArray(history)) return [];

        return history
            .filter((item) => {
                if (!item || typeof item.date !== "string") return false;

                const dateValid = /^\d{4}-\d{2}-\d{2}$/.test(item.date);

                return dateValid &&
                    ["open", "high", "low", "close", "volume"].every(
                        (key) => number(item[key]) !== null
                    ) &&
                    item.high >= item.low &&
                    item.high >= item.open &&
                    item.high >= item.close &&
                    item.low <= item.open &&
                    item.low <= item.close;
            })
            .sort((a, b) => a.date.localeCompare(b.date));
    }

    function validateIntradayHistory(history) {
        if (!Array.isArray(history)) return [];

        return history
            .filter((item) => {
                if (!item || !Number.isSafeInteger(item.time) || item.time <= 0) {
                    return false;
                }

                return (
                    ["open", "high", "low", "close", "volume"].every(
                        (key) => number(item[key]) !== null
                    ) &&
                    item.open > 0 &&
                    item.high > 0 &&
                    item.low > 0 &&
                    item.close > 0 &&
                    item.volume >= 0 &&
                    item.high >= item.low &&
                    item.high >= item.open &&
                    item.high >= item.close &&
                    item.low <= item.open &&
                    item.low <= item.close
                );
            })
            .sort((a, b) => a.time - b.time);
    }

    async function loadIntraday(symbol, options = {}) {
        const silent = options.silent === true;
        const currentRequest = ++state.intradayRequestId;
        const interval = state.interval;

        if (!silent) {
            state.intradayHistory = [];
            setStatus(`Loading ${interval} candles for ${symbol}...`, "normal");
            setText("chart-symbol-label", `${symbol} · ${interval} candles`);
        }

        try {
            const response = await fetch(
                `/api/stocks/intraday/${encodeURIComponent(symbol)}?interval=${encodeURIComponent(interval)}`,
                {
                    method: "GET",
                    credentials: "same-origin",
                    headers: {
                        Accept: "application/json"
                    }
                }
            );

            if (
                currentRequest !== state.intradayRequestId ||
                symbol !== state.symbol ||
                interval !== state.interval
            ) return;

            if (response.status === 401 || response.status === 403) {
                throw new Error("Your session has expired. Please log in again.");
            }

            const payload = await response.json().catch(() => ({}));

            if (!response.ok) {
                throw new Error(
                    payload.error || `Intraday request failed (${response.status}).`
                );
            }

            if (
                payload.symbol !== symbol ||
                payload.interval !== interval
            ) {
                throw new Error("The server returned unexpected intraday data.");
            }

            if (currentRequest !== state.intradayRequestId) return;

            const history = validateIntradayHistory(payload.history);

            if (!history.length) {
                throw new Error("No valid intraday candles were returned.");
            }

            state.intradayHistory = history;
            recordMarketSuccess("intraday");
            renderCharts({ preserveViewport: silent });

            setText(
                "trading-history-source",
                payload.dataStatus?.source || "Yahoo Finance intraday candles"
            );

            if (!silent) {
                setBadge("Intraday data loaded", "success");
                setText(
                    "trading-last-updated",
                    `Updated ${new Date().toLocaleTimeString()}`
                );
            }

            return true;
        } catch (error) {
            if (currentRequest !== state.intradayRequestId) return false;

            recordMarketFailure("intraday", error);
            console.error("Intraday chart error:", error);

            if (silent) {
                setBadge("Live update delayed", "warning");
                return false;
            }

            state.intradayHistory = [];
            renderCharts();

            setBadge("Intraday data unavailable", "error");

            setStatus(
                error instanceof Error
                    ? error.message
                    : "Unable to load intraday market data.",
                "error"
            );

            return false;
        }
    }
    async function loadSymbol(symbol) {
        const normalized = String(symbol || "").trim().toUpperCase();

        if (!/^[A-Z0-9.^_-]{1,20}$/.test(normalized)) {
            setStatus("Enter a valid ticker symbol.", "error");
            return;
        }

        state.symbol = normalized;
        state.liveQuote = null;
        state.requestId += 1;
        state.intradayRequestId += 1;

        const currentRequest = state.requestId;

        if (elements.symbolInput) {
            elements.symbolInput.value = normalized;
        }

        updateWatchlist();
        setLoading(true);
        setBadge("Loading data", "normal");
        setStatus(`Loading ${normalized} market data...`, "normal");

        try {
            const response = await fetch(
                `/api/stocks/${encodeURIComponent(normalized)}`,
                {
                    method: "GET",
                    credentials: "same-origin",
                    headers: {
                        Accept: "application/json"
                    }
                }
            );

            if (currentRequest !== state.requestId) return;

            if (response.status === 401 || response.status === 403) {
                throw new Error("Your session has expired. Please log in again.");
            }

            const payload = await response.json().catch(() => ({}));

            if (!response.ok) {
                throw new Error(payload.error || `Request failed (${response.status}).`);
            }

            if (currentRequest !== state.requestId) return;

            if (!payload || payload.symbol !== normalized) {
                throw new Error("The server returned an unexpected stock response.");
            }

            state.history = validateHistory(payload.history);
            state.lastDailyRefreshAt = Date.now();

            if (state.history.length) {
                recordMarketSuccess("daily");
            }

            renderQuote(payload);
            renderIndicators(payload);
            renderFundamentals(payload);
            renderDataStatus(payload);

            if (state.interval === "1d") {
                renderCharts();
            } else {
                await loadIntraday(normalized);
            }

            setText("trading-last-updated", `Updated ${new Date().toLocaleTimeString()}`);

            if (state.interval === "1d") {
                if (state.history.length) {
                    setBadge("Market data loaded", "success");
                } else {
                    setBadge("Quote / history limited", "warning");
                }
            }
        } catch (error) {
            if (currentRequest !== state.requestId) return;

            console.error("Trading workspace error:", error);

            const message = error instanceof Error
                ? error.message
                : "Unable to load market data.";

            setBadge("Data unavailable", "error");
            setStatus(message, "error");
            setText("trading-last-updated", "Update failed");

            if (/session has expired/i.test(message)) {
                setText("market-session-status", "Authentication required");
            }
        } finally {
            if (currentRequest === state.requestId) {
                setLoading(false);
            }
        }
    }

    function scheduleLiveRefresh() {
        renderMarketMonitor();

        if (state.liveRefreshTimer !== null) {
            clearTimeout(state.liveRefreshTimer);
        }

        state.liveRefreshTimer = setTimeout(() => {
            state.liveRefreshTimer = null;
            void refreshMarketData();
        }, 30000);
    }

    async function refreshMarketData() {
        if (state.liveRefreshInFlight) return;

        if (document.hidden) {
            scheduleLiveRefresh();
            return;
        }

        state.liveRefreshInFlight = true;
        const symbol = state.symbol;
        const interval = state.interval;

        try {
            try {
                const response = await fetch(
                    `/api/stocks/quote/${encodeURIComponent(symbol)}`,
                    {
                        method: "GET",
                        credentials: "same-origin",
                        headers: {
                            Accept: "application/json"
                        }
                    }
                );

                if (symbol !== state.symbol) return;

                if (response.status === 401 || response.status === 403) {
                    throw new Error("Your session has expired. Please log in again.");
                }

                const payload = await response.json().catch(() => ({}));

                if (!response.ok) {
                    throw new Error(
                        payload.error || `Live quote request failed (${response.status}).`
                    );
                }

                if (
                    payload.symbol !== symbol ||
                    !payload.quote ||
                    number(payload.quote.current) === null ||
                    number(payload.quote.current) <= 0
                ) {
                    throw new Error("The server returned an invalid live quote.");
                }

                if (symbol === state.symbol) {
                    renderLiveQuote(payload);
                    recordMarketSuccess("quote");
                }
            } catch (error) {
                if (symbol === state.symbol) {
                    recordMarketFailure("quote", error);
                    console.warn("Live quote refresh delayed:", error);
                    setBadge("Live update delayed", "warning");
                }
            }

            if (
                symbol === state.symbol &&
                interval === state.interval &&
                interval === "1d" &&
                Date.now() - state.lastDailyRefreshAt >= 5 * 60 * 1000
            ) {
                try {
                    const response = await fetch(
                        `/api/stocks/daily/${encodeURIComponent(symbol)}`,
                        {
                            method: "GET",
                            credentials: "same-origin",
                            headers: {
                                Accept: "application/json"
                            }
                        }
                    );

                    if (symbol !== state.symbol || interval !== state.interval) {
                        return;
                    }

                    if (response.status === 401 || response.status === 403) {
                        throw new Error("Your session has expired. Please log in again.");
                    }

                    const payload = await response.json().catch(() => ({}));

                    if (!response.ok) {
                        throw new Error(
                            payload.error || `Daily candle refresh failed (${response.status}).`
                        );
                    }

                    if (
                        payload.symbol !== symbol ||
                        !Array.isArray(payload.history)
                    ) {
                        throw new Error("The server returned invalid daily candle data.");
                    }

                    const refreshedHistory = validateHistory(payload.history);

                    if (!refreshedHistory.length) {
                        throw new Error("No daily candles were returned.");
                    }

                    if (symbol === state.symbol && interval === state.interval) {
                        state.history = refreshedHistory;
                        state.lastDailyRefreshAt = Date.now();
                        recordMarketSuccess("daily");

                        renderCharts({ preserveViewport: true });

                        // Reapply the latest quote to today's candle if available.
                        if (state.liveQuote) {
                            renderLiveQuote(state.liveQuote);
                        }

                        setText(
                            "trading-last-updated",
                            `Daily candles updated ${new Date().toLocaleTimeString()}`
                        );
                    }
                } catch (error) {
                    if (symbol === state.symbol && interval === state.interval) {
                        recordMarketFailure("daily", error);
                        console.warn("Daily candle refresh delayed:", error);
                        setBadge("Live update delayed", "warning");
                    }
                }
            }

            if (
                symbol === state.symbol &&
                interval === state.interval &&
                interval !== "1d"
            ) {
                await loadIntraday(symbol, { silent: true });
            }
        } finally {
            state.liveRefreshInFlight = false;
            scheduleLiveRefresh();
        }
    }
    function bindEvents() {
        document.addEventListener("visibilitychange", () => {
            if (!document.hidden) {
                if (state.liveRefreshTimer !== null) {
                    clearTimeout(state.liveRefreshTimer);
                    state.liveRefreshTimer = null;
                }

                void refreshMarketData();
            }
        });

        window.addEventListener("pagehide", () => {
            if (state.liveRefreshTimer !== null) {
                clearTimeout(state.liveRefreshTimer);
                state.liveRefreshTimer = null;
            }
        });

        if (elements.searchForm) {
            elements.searchForm.addEventListener("submit", (event) => {
                event.preventDefault();
                loadSymbol(elements.symbolInput?.value);
            });
        }

        if (elements.refreshButton) {
            elements.refreshButton.addEventListener("click", () => {
                loadSymbol(state.symbol);
            });
        }

        if (elements.watchlistAddForm) {
            elements.watchlistAddForm.addEventListener("submit", (event) => {
                event.preventDefault();
                void addWatchlistSymbol(elements.watchlistSymbolInput?.value);
            });
        }

        if (elements.watchlist) {
            elements.watchlist.addEventListener("click", (event) => {
                const removeButton = event.target.closest("[data-action='remove']");
                if (removeButton) {
                    void removeWatchlistSymbol(removeButton.dataset.symbol);
                    return;
                }

                const button = event.target.closest(".watchlist-symbol[data-symbol]");
                if (!button) return;

                loadSymbol(button.dataset.symbol);
            });
        }

        document.querySelectorAll("[data-interval]").forEach((button) => {
            button.addEventListener("click", () => {
                const interval = button.dataset.interval;

                if (!["1d", "1m", "5m", "15m", "1h"].includes(interval)) {
                    return;
                }

                state.interval = interval;
                renderMarketMonitor();

                document.querySelectorAll("[data-interval]").forEach((item) => {
                    const active = item.dataset.interval === interval;
                    item.classList.toggle("active", active);
                    item.setAttribute("aria-pressed", String(active));
                });

                if (elements.rangeControls) {
                    elements.rangeControls.hidden = interval !== "1d";
                }

                if (interval === "1d") {
                    state.intradayRequestId += 1;
                    renderCharts();
                } else {
                    loadIntraday(state.symbol);
                }
            });
        });

        document.querySelectorAll("[data-range]").forEach((button) => {
            button.addEventListener("click", () => {
                const range = button.dataset.range;

                if (!["1M", "3M", "6M", "1Y", "ALL"].includes(range)) {
                    return;
                }

                state.range = range;

                document.querySelectorAll("[data-range]").forEach((item) => {
                    const active = item === button;
                    item.classList.toggle("active", active);
                    item.setAttribute("aria-pressed", String(active));
                });

                renderCharts();
            });
        });
    }

    function initialize() {
        bindEvents();

        if (!createCharts()) {
            setBadge("Chart unavailable", "error");
        }

        updateWatchlist();
        void loadWatchlist();
        loadSymbol(state.symbol);
        scheduleLiveRefresh();
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", initialize, { once: true });
    } else {
        initialize();
    }
})();
