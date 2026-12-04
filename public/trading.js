(() => {
    "use strict";

    const $ = (id) => document.getElementById(id);

    const state = {
        symbol: "AAPL",
        range: "6M",
        interval: "1d",
        history: [],
        intradayHistory: [],
        requestId: 0,
        intradayRequestId: 0,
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

    function updateWatchlist() {
        if (!elements.watchlist) return;

        elements.watchlist.querySelectorAll("[data-symbol]").forEach((button) => {
            const active = button.dataset.symbol === state.symbol;
            button.classList.toggle("active", active);
            button.setAttribute("aria-pressed", String(active));
        });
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

    function renderCharts() {
        if (!state.candleSeries || !state.volumeSeries) return;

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

            state.priceChart.timeScale().fitContent();
            state.volumeChart.timeScale().fitContent();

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

        state.priceChart.timeScale().fitContent();
        state.volumeChart.timeScale().fitContent();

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

    async function loadIntraday(symbol) {
        const currentRequest = ++state.intradayRequestId;
        const interval = state.interval;

        state.intradayHistory = [];

        setStatus(`Loading ${interval} candles for ${symbol}...`, "normal");
        setText("chart-symbol-label", `${symbol} · ${interval} candles`);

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

            if (currentRequest !== state.intradayRequestId) return;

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

            state.intradayHistory = validateIntradayHistory(payload.history);

            if (!state.intradayHistory.length) {
                throw new Error("No valid intraday candles were returned.");
            }

            renderCharts();

            setText(
                "trading-history-source",
                payload.dataStatus?.source || "Yahoo Finance intraday candles"
            );

            setBadge("Intraday data loaded", "success");

            setText(
                "trading-last-updated",
                `Updated ${new Date().toLocaleTimeString()}`
            );
        } catch (error) {
            if (currentRequest !== state.intradayRequestId) return;

            console.error("Intraday chart error:", error);

            state.intradayHistory = [];
            renderCharts();

            setBadge("Intraday data unavailable", "error");

            setStatus(
                error instanceof Error
                    ? error.message
                    : "Unable to load intraday market data.",
                "error"
            );
        }
    }
    async function loadSymbol(symbol) {
        const normalized = String(symbol || "").trim().toUpperCase();

        if (!/^[A-Z0-9.^_-]{1,20}$/.test(normalized)) {
            setStatus("Enter a valid ticker symbol.", "error");
            return;
        }

        state.symbol = normalized;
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

    function bindEvents() {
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

        if (elements.watchlist) {
            elements.watchlist.addEventListener("click", (event) => {
                const button = event.target.closest("[data-symbol]");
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
        loadSymbol(state.symbol);
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", initialize, { once: true });
    } else {
        initialize();
    }
})();
