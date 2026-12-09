import { calculateBollingerBands } from "./bollinger-bands.js";

import {
    getIndicatorValues,
    calculateTradingSignal
} from "./trading-signal-engine.js";

"use strict";

const form = document.getElementById("ta-search-form");
const symbolInput = document.getElementById("ta-symbol");
const analyzeButton = document.getElementById("ta-analyze-button");
const message = document.getElementById("ta-message");

let currentCurrency = "USD";
let activeRequest = 0;
let activeChartTimeframe = "1D";
let timeframeRequest = 0;
let lastStockData = null;
let resizeTimeout;
let paperAccountReady = false;
let currentPaperSignal = "HOLD";
let paperOrderPrepared = false;
let paperOrderSubmitting = false;
let pendingPaperOrderId = null;
let pendingPaperOrderKey = null;

let priceChart = null;
let volumeChart = null;
let candleSeries = null;
let sma20Series = null;
let sma50Series = null;
let ema20Series = null;
let bollingerUpperSeries = null;
let bollingerLowerSeries = null;
let volumeSeries = null;
let syncingCharts = false;

function el(id) {
    return document.getElementById(id);
}

function setText(id, value) {
    el(id).textContent = value;
}

function addListItem(list, value) {
    if (!(list instanceof HTMLElement)) {
        throw new TypeError("A valid HTML list element is required.");
    }

    const item = document.createElement("li");
    item.textContent = String(value ?? "");
    list.appendChild(item);
}

function num(value) {
    return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function fmtPrice(value) {
    const n = num(value);
    if (n === null) return "Unavailable";

    try {
        return new Intl.NumberFormat(undefined, {
            style: "currency",
            currency: currentCurrency,
            maximumFractionDigits: 2
        }).format(n);
    } catch {
        return `${n.toFixed(2)} ${currentCurrency}`;
    }
}

function updatePaperSignalActions(signal = currentPaperSignal) {
    currentPaperSignal = signal;

    const quotePrice = Number(lastStockData?.quote?.current);
    const symbol = String(lastStockData?.symbol || symbolInput.value || "")
        .trim()
        .toUpperCase();

    const stockReady =
        /^[A-Z0-9.^_-]{1,20}$/.test(symbol) &&
        Number.isFinite(quotePrice) &&
        quotePrice > 0;

    const ready = paperAccountReady && stockReady;

    el("ta-prepare-buy").disabled =
        !ready || signal !== "BUY BIAS";

    el("ta-prepare-sell").disabled =
        !ready || signal !== "SELL BIAS";

    if (!paperAccountReady) {
        setText(
            "ta-signal-action-message",
            "Load or create a paper-trading account to prepare simulated orders."
        );
    } else if (!stockReady) {
        setText(
            "ta-signal-action-message",
            "Load valid stock price data before preparing an order."
        );
    } else if (signal === "BUY BIAS") {
        setText(
            "ta-signal-action-message",
            "BUY BIAS detected. You can prepare a simulated BUY order for review."
        );
    } else if (signal === "SELL BIAS") {
        setText(
            "ta-signal-action-message",
            "SELL BIAS detected. You can prepare a simulated SELL order; sufficient shares must already be held."
        );
    } else {
        setText(
            "ta-signal-action-message",
            "HOLD signal: no signal-based order action is available."
        );
    }
}

function preparePaperOrder(side) {
    if (!paperAccountReady || !lastStockData) {
        setText(
            "ta-paper-order-message",
            "Load a stock and an active paper account first."
        );
        return;
    }

    const expectedSignal = side === "BUY" ? "BUY BIAS" : "SELL BIAS";

    if (currentPaperSignal !== expectedSignal) {
        setText(
            "ta-paper-order-message",
            "The current technical signal does not authorize this preparation action."
        );
        return;
    }

    const symbol = String(lastStockData.symbol || symbolInput.value || "")
        .trim()
        .toUpperCase();

    const price = Number(lastStockData.quote?.current);

    if (
        !/^[A-Z0-9.^_-]{1,20}$/.test(symbol) ||
        !Number.isFinite(price) ||
        price <= 0
    ) {
        setText(
            "ta-paper-order-message",
            "A valid stock symbol and current price are required."
        );
        return;
    }

    setText("ta-paper-symbol", symbol);
    el("ta-paper-side").value = side;
    el("ta-paper-side").disabled = false;
    el("ta-paper-quantity").disabled = false;
    el("ta-paper-confirm").checked = false;
    el("ta-paper-confirm").disabled = false;

    setText(
        "ta-paper-estimated-total",
        fmtPrice(price * Number(el("ta-paper-quantity").value || 1))
    );

    setText(
        "ta-paper-order-message",
        `${side} order prepared for ${symbol}. Review the quantity and estimated value. No order has been placed.`
    );

    setText("ta-paper-order-result", "");
    paperOrderPrepared = true;
    pendingPaperOrderId = null;
    pendingPaperOrderKey = null;
    updatePaperOrderControls();
}
function clearPreparedPaperOrder(messageText = "Prepare an order after stock analysis is ready.") {
    paperOrderPrepared = false;
    pendingPaperOrderId = null;
    pendingPaperOrderKey = null;

    el("ta-paper-side").disabled = true;
    el("ta-paper-quantity").disabled = true;
    el("ta-paper-confirm").checked = false;
    el("ta-paper-confirm").disabled = true;
    el("ta-paper-submit").disabled = true;

    setText("ta-paper-symbol", "—");
    setText("ta-paper-estimated-total", "—");
    setText("ta-paper-order-message", messageText);
}

function updatePaperOrderControls() {
    const side = el("ta-paper-side").value;
    const quantity = Number(el("ta-paper-quantity").value);
    const symbol = el("ta-paper-symbol").textContent.trim();
    const quoteSymbol = String(lastStockData?.symbol || "").trim().toUpperCase();
    const price = Number(lastStockData?.quote?.current);
    const expectedSignal = side === "BUY" ? "BUY BIAS" : "SELL BIAS";

    const valid =
        paperAccountReady &&
        paperOrderPrepared &&
        !paperOrderSubmitting &&
        currentPaperSignal === expectedSignal &&
        /^[A-Z0-9.^_-]{1,20}$/.test(symbol) &&
        symbol === quoteSymbol &&
        (side === "BUY" || side === "SELL") &&
        Number.isInteger(quantity) &&
        quantity >= 1 &&
        quantity <= 1000000 &&
        Number.isFinite(price) &&
        price > 0;

    setText(
        "ta-paper-estimated-total",
        valid ? fmtPrice(price * quantity) : "—"
    );

    el("ta-paper-submit").disabled =
        !valid || !el("ta-paper-confirm").checked;
}

async function submitPaperOrder() {
    if (paperOrderSubmitting) return;

    updatePaperOrderControls();

    const side = el("ta-paper-side").value;
    const quantity = Number(el("ta-paper-quantity").value);
    const symbol = el("ta-paper-symbol").textContent.trim();
    const expectedSignal = side === "BUY" ? "BUY BIAS" : "SELL BIAS";
    const payloadKey = JSON.stringify({ symbol, side, quantity });

    if (
        !paperAccountReady ||
        !paperOrderPrepared ||
        currentPaperSignal !== expectedSignal ||
        !el("ta-paper-confirm").checked ||
        !/^[A-Z0-9.^_-]{1,20}$/.test(symbol) ||
        !Number.isInteger(quantity) ||
        quantity < 1 ||
        quantity > 1000000 ||
        !lastStockData ||
        symbol !== String(lastStockData.symbol || "").trim().toUpperCase()
    ) {
        setText(
            "ta-paper-order-message",
            "Review the prepared order, check the signal, enter a valid whole-share quantity, and confirm it."
        );
        updatePaperOrderControls();
        return;
    }

    if (!pendingPaperOrderId || pendingPaperOrderKey !== payloadKey) {
        pendingPaperOrderId = globalThis.crypto?.randomUUID
            ? globalThis.crypto.randomUUID()
            : `paper-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        pendingPaperOrderKey = payloadKey;
    }

    paperOrderSubmitting = true;
    el("ta-paper-submit").disabled = true;
    setText("ta-paper-order-message", "Submitting simulated paper order...");

    try {
        const response = await fetch("/api/paper-trading/orders", {
            method: "POST",
            credentials: "same-origin",
            headers: {
                Accept: "application/json",
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                symbol,
                side,
                quantity,
                clientOrderId: pendingPaperOrderId
            })
        });

        const data = await response.json().catch(() => ({}));

        if (response.status === 401) {
            throw new Error("Please log in to TaskSpace before placing a paper order.");
        }

        if (!response.ok) {
            throw new Error(data.error || `Order request failed (${response.status}).`);
        }

        const order = data.order;

        if (!order || typeof order !== "object") {
            throw new Error("The server response did not contain a valid order.");
        }

        const executionPrice = Number(order.execution_price);
        const totalValue = Number(order.total_value);

        if (
            !Number.isFinite(executionPrice) ||
            executionPrice <= 0 ||
            !Number.isFinite(totalValue) ||
            totalValue <= 0
        ) {
            throw new Error("The server returned invalid execution details. Retry safely using the same order ID.");
        }

        paperOrderPrepared = false;
        pendingPaperOrderId = null;
        pendingPaperOrderKey = null;

        el("ta-paper-side").disabled = true;
        el("ta-paper-quantity").disabled = true;
        el("ta-paper-confirm").checked = false;
        el("ta-paper-confirm").disabled = true;
        el("ta-paper-submit").disabled = true;

        setText(
            "ta-paper-order-message",
            data.duplicate
                ? "This simulated order had already been processed. No second order was placed."
                : "Simulated paper order executed successfully."
        );

        setText(
            "ta-paper-order-result",
            `${order.side} ${order.quantity} ${order.symbol} shares at ${fmtPrice(executionPrice)} each. Total: ${fmtPrice(totalValue)}. Quote timestamp: ${order.quote_timestamp || "Not provided"}.`
        );

        await loadPaperTradingAccount();
    } catch (error) {
        setText(
            "ta-paper-order-message",
            error instanceof Error
                ? error.message
                : "The order request failed. Retry the same order safely."
        );
    } finally {
        paperOrderSubmitting = false;
        updatePaperOrderControls();
    }
}
function fmtNum(value, digits = 2) {
    const n = num(value);
    return n === null ? "Unavailable" : n.toLocaleString(undefined, {
        maximumFractionDigits: digits
    });
}

function fmtVolume(value) {
    const n = num(value);
    return n === null ? "—" : new Intl.NumberFormat(undefined, {
        notation: "compact",
        maximumFractionDigits: 2
    }).format(n);
}

function fmtDate(value) {
    if (typeof value !== "string") return "—";
    const date = new Date(`${value}T00:00:00Z`);
    return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat(undefined, {
        year: "numeric", month: "short", day: "numeric", timeZone: "UTC"
    }).format(date);
}

function clearIndicatorDisplays() {
    [
        "ta-rsi", "ta-sma20", "ta-sma50", "ta-ema20",
        "ta-macd", "ta-macd-signal", "ta-macd-histogram"
    ].forEach((id) => setText(id, "—"));

    setText("ta-rsi-interpretation", "Waiting for data.");
    setText("ta-signal", "—");
    setText("ta-score", "—");
    setText("ta-signal-summary", "Waiting for indicators.");
    setText("ta-trend", "—");
    setText("ta-trend-details", "Waiting for data.");
    setText("ta-agreement", "—");
    setText("ta-support", "—");
    setText("ta-resistance", "—");
    setText("ta-support-distance", "Waiting for data.");
    setText("ta-resistance-distance", "Waiting for data.");
    setText("ta-price-position", "—");
    el("ta-signal-reasons").replaceChildren();
    el("ta-alerts").replaceChildren();
}

function createCharts() {
    const charts = window.LightweightCharts;

    if (
        !charts ||
        typeof charts.createChart !== "function" ||
        !charts.CandlestickSeries ||
        !charts.HistogramSeries ||
        !charts.LineSeries
    ) {
        throw new Error("Lightweight Charts 5 is unavailable or incompatible.");
    }

    const priceContainer = el("ta-price-chart");
    const volumeContainer = el("ta-volume-chart");

    if (!priceContainer || !volumeContainer) {
        throw new Error("The price or volume chart container is missing.");
    }

    if (priceChart && volumeChart) {
        return;
    }

    const commonOptions = {
        layout: {
            background: {
                type: charts.ColorType.Solid,
                color: "#0b1120"
            },
            textColor: "#94a3b8",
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
        }
    };

    priceChart = charts.createChart(priceContainer, {
        ...commonOptions,
        width: priceContainer.clientWidth,
        height: priceContainer.clientHeight || 280
    });

    candleSeries = priceChart.addSeries(
        charts.CandlestickSeries,
        {
            upColor: "#34d399",
            downColor: "#fb7185",
            borderUpColor: "#34d399",
            borderDownColor: "#fb7185",
            wickUpColor: "#34d399",
            wickDownColor: "#fb7185"
        }
    );

    sma20Series = priceChart.addSeries(charts.LineSeries, {
        color: "#38bdf8",
        lineWidth: 2,
        title: "SMA 20",
        priceLineVisible: false
    });

    sma50Series = priceChart.addSeries(charts.LineSeries, {
        color: "#a78bfa",
        lineWidth: 2,
        title: "SMA 50",
        priceLineVisible: false
    });

    ema20Series = priceChart.addSeries(charts.LineSeries, {
        color: "#fbbf24",
        lineWidth: 2,
        title: "EMA 20",
        priceLineVisible: false
    });

    bollingerUpperSeries = priceChart.addSeries(charts.LineSeries, {
        color: "#2dd4bf",
        lineWidth: 1,
        title: "BB Upper",
        priceLineVisible: false
    });

    bollingerLowerSeries = priceChart.addSeries(charts.LineSeries, {
        color: "#2dd4bf",
        lineWidth: 1,
        title: "BB Lower",
        priceLineVisible: false
    });

    el("ta-toggle-sma20").addEventListener("change", (event) => {
        sma20Series.applyOptions({ visible: event.target.checked });
    });

    el("ta-toggle-sma50").addEventListener("change", (event) => {
        sma50Series.applyOptions({ visible: event.target.checked });
    });

    el("ta-toggle-ema20").addEventListener("change", (event) => {
        ema20Series.applyOptions({ visible: event.target.checked });
    });

    el("ta-toggle-bollinger").addEventListener("change", (event) => {
        const visible = event.target.checked;
        bollingerUpperSeries.applyOptions({ visible });
        bollingerLowerSeries.applyOptions({ visible });
    });

    volumeChart = charts.createChart(volumeContainer, {
        ...commonOptions,
        width: volumeContainer.clientWidth,
        height: volumeContainer.clientHeight || 280,
        rightPriceScale: {
            borderColor: "#344154",
            scaleMargins: {
                top: 0.1,
                bottom: 0
            }
        }
    });

    volumeSeries = volumeChart.addSeries(
        charts.HistogramSeries,
        {
            priceFormat: { type: "volume" },
            priceScaleId: "",
            lastValueVisible: false,
            priceLineVisible: false
        }
    );

    priceChart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
        if (!range || syncingCharts || !volumeChart) return;

        syncingCharts = true;
        volumeChart.timeScale().setVisibleLogicalRange(range);
        syncingCharts = false;
    });

    volumeChart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
        if (!range || syncingCharts || !priceChart) return;

        syncingCharts = true;
        priceChart.timeScale().setVisibleLogicalRange(range);
        syncingCharts = false;
    });

    resizeCharts();
}

function renderCharts(history) {
    if (!priceChart || !volumeChart) {
        createCharts();
    }

    const validHistory = history
        .filter((item) =>
            typeof item.date === "string" &&
            num(item.open) !== null &&
            num(item.high) !== null &&
            num(item.low) !== null &&
            num(item.close) !== null
        )
        .slice()
        .sort((a, b) => a.date.localeCompare(b.date));

    const candles = validHistory.map((item) => ({
        time: item.date,
        open: item.open,
        high: item.high,
        low: item.low,
        close: item.close
    }));

    const sma20 = [];
    const sma50 = [];
    const ema20 = [];

    const closes = validHistory.map((item) => Number(item.close));
    const bollingerBands = calculateBollingerBands(closes, 20, 2);

    const bollingerUpper = bollingerBands.map((band) => ({
        time: validHistory[band.index].date,
        value: band.upper
    }));

    const bollingerLower = bollingerBands.map((band) => ({
        time: validHistory[band.index].date,
        value: band.lower
    }));

    const emaPeriod = 20;
    const emaMultiplier = 2 / (emaPeriod + 1);
    let previousEma20 = null;

    validHistory.forEach((item, index) => {
        const close = Number(item.close);

        if (index >= 19) {
            const average20 = validHistory
                .slice(index - 19, index + 1)
                .reduce((sum, entry) => sum + Number(entry.close), 0) / 20;

            sma20.push({
                time: item.date,
                value: average20
            });

            previousEma20 = previousEma20 === null
                ? average20
                : (close - previousEma20) * emaMultiplier + previousEma20;

            ema20.push({
                time: item.date,
                value: previousEma20
            });
        }

        if (index >= 49) {
            const average50 = validHistory
                .slice(index - 49, index + 1)
                .reduce((sum, entry) => sum + Number(entry.close), 0) / 50;

            sma50.push({
                time: item.date,
                value: average50
            });
        }
    });

    const volumes = validHistory
        .filter((item) => num(item.volume) !== null)
        .map((item) => ({
            time: item.date,
            value: item.volume,
            color: item.close >= item.open ? "#34d399" : "#fb7185"
        }));

    candleSeries.setData(candles);
    sma20Series.setData(sma20);
    sma50Series.setData(sma50);
    ema20Series.setData(ema20);
    bollingerUpperSeries.setData(bollingerUpper);
    bollingerLowerSeries.setData(bollingerLower);
    volumeSeries.setData(volumes);

    if (candles.length) {
        priceChart.timeScale().fitContent();
        volumeChart.timeScale().fitContent();

        setText(
            "ta-price-chart-message",
            `${candles.length} daily candlesticks loaded.`
        );
        setText(
            "ta-volume-message",
            `${volumes.length} daily trading-volume records loaded.`
        );
    } else {
        setText("ta-price-chart-message", "No daily price history is available.");
        setText("ta-volume-message", "Trading volume is unavailable.");
    }
}

function setChartTimeframeOptions(isIntraday) {
    if (!priceChart || !volumeChart) return;

    const timeVisible = Boolean(isIntraday);

    priceChart.applyOptions({
        timeScale: {
            timeVisible,
            secondsVisible: false
        }
    });

    volumeChart.applyOptions({
        timeScale: {
            timeVisible,
            secondsVisible: false
        }
    });

    const overlays = [
        ["ta-toggle-sma20", sma20Series],
        ["ta-toggle-sma50", sma50Series],
        ["ta-toggle-ema20", ema20Series],
        ["ta-toggle-bollinger", null]
    ];

    for (const [controlId, series] of overlays) {
        const control = el(controlId);
        if (!control) continue;

        if (series) {
            series.applyOptions({
                visible: !isIntraday && control.checked
            });
        }
    }

    if (bollingerUpperSeries && bollingerLowerSeries) {
        const bollingerVisible = !isIntraday &&
            Boolean(el("ta-toggle-bollinger")?.checked);

        bollingerUpperSeries.applyOptions({ visible: bollingerVisible });
        bollingerLowerSeries.applyOptions({ visible: bollingerVisible });
    }
}

function renderDailyTimeframe(history, timeframe) {
    const validHistory = Array.isArray(history)
        ? history.filter((item) =>
            typeof item.date === "string" &&
            num(item.open) !== null &&
            num(item.high) !== null &&
            num(item.low) !== null &&
            num(item.close) !== null
        )
        : [];

    if (!validHistory.length) {
        renderCharts([]);
        return;
    }

    const sortedHistory = validHistory
        .slice()
        .sort((a, b) => a.date.localeCompare(b.date));

    const latestDate = new Date(`${sortedHistory[sortedHistory.length - 1].date}T00:00:00Z`);
    const days = timeframe === "1Y" ? 365 : 90;
    const cutoff = new Date(latestDate.getTime() - days * 24 * 60 * 60 * 1000);
    const filteredHistory = sortedHistory.filter((item) => {
        const date = new Date(`${item.date}T00:00:00Z`);
        return date >= cutoff && date <= latestDate;
    });

    setChartTimeframeOptions(false);
    renderCharts(filteredHistory);

    setText(
        "ta-price-chart-message",
        `${filteredHistory.length} daily candlesticks loaded (${timeframe}).`
    );
    setText(
        "ta-volume-message",
        `${filteredHistory.filter((item) => num(item.volume) !== null).length} daily trading-volume records loaded.`
    );
}

function renderIntradayCharts(history, timeframe) {
    if (!priceChart || !volumeChart) {
        createCharts();
    }

    const validHistory = Array.isArray(history)
        ? history.filter((item) =>
            Number.isFinite(Number(item.time)) &&
            num(item.open) !== null &&
            num(item.high) !== null &&
            num(item.low) !== null &&
            num(item.close) !== null
        ).slice().sort((a, b) => Number(a.time) - Number(b.time))
        : [];

    let filteredHistory = validHistory;

    if (timeframe === "1D" && validHistory.length) {
        const latestSession = validHistory[validHistory.length - 1].date?.slice(0, 10);
        filteredHistory = validHistory.filter(
            (item) => item.date?.slice(0, 10) === latestSession
        );
    } else if (timeframe === "5D" && validHistory.length) {
        const sessions = [...new Set(
            validHistory.map((item) => item.date?.slice(0, 10)).filter(Boolean)
        )].slice(-5);
        const sessionSet = new Set(sessions);

        filteredHistory = validHistory.filter(
            (item) => sessionSet.has(item.date?.slice(0, 10))
        );
    } else if (timeframe === "1M" && validHistory.length) {
        const latestTime = Number(validHistory[validHistory.length - 1].time);
        const cutoff = latestTime - 31 * 24 * 60 * 60;

        filteredHistory = validHistory.filter(
            (item) => Number(item.time) >= cutoff
        );
    }

    const candles = filteredHistory.map((item) => ({
        time: Number(item.time),
        open: Number(item.open),
        high: Number(item.high),
        low: Number(item.low),
        close: Number(item.close)
    }));

    const volumes = filteredHistory
        .filter((item) => num(item.volume) !== null)
        .map((item) => ({
            time: Number(item.time),
            value: Number(item.volume),
            color: Number(item.close) >= Number(item.open) ? "#34d399" : "#fb7185"
        }));

    candleSeries.setData(candles);
    sma20Series.setData([]);
    sma50Series.setData([]);
    ema20Series.setData([]);
    bollingerUpperSeries.setData([]);
    bollingerLowerSeries.setData([]);
    volumeSeries.setData(volumes);

    setChartTimeframeOptions(true);

    if (candles.length) {
        priceChart.timeScale().fitContent();
        volumeChart.timeScale().fitContent();

        setText(
            "ta-price-chart-message",
            `${candles.length} intraday candlesticks loaded (${timeframe}).`
        );
        setText(
            "ta-volume-message",
            `${volumes.length} intraday trading-volume records loaded.`
        );
    } else {
        setText("ta-price-chart-message", `No intraday price history is available for ${timeframe}.`);
        setText("ta-volume-message", "Intraday trading volume is unavailable.");
    }
}
function updateTimeframeButtons(timeframe, disabled = false) {
    const controls = el("ta-timeframe-controls");
    if (!controls) return;

    controls.querySelectorAll("[data-ta-timeframe]").forEach((button) => {
        const active = button.dataset.taTimeframe === timeframe;

        button.classList.toggle("is-active", active);
        button.setAttribute("aria-pressed", String(active));
        button.disabled = disabled;
    });
}

async function loadChartTimeframe(timeframe) {
    const supportedTimeframes = ["1D", "5D", "1M", "3M", "1Y"];

    if (!supportedTimeframes.includes(timeframe) || !lastStockData) {
        return;
    }

    const previousTimeframe = activeChartTimeframe;
    const requestId = ++timeframeRequest;
    const stockRequestId = activeRequest;
    const symbol = lastStockData.symbol;

    activeChartTimeframe = timeframe;
    updateTimeframeButtons(timeframe, true);

    if (timeframe === "3M" || timeframe === "1Y") {
        try {
            renderDailyTimeframe(lastStockData.history, timeframe);
        } catch (error) {
            activeChartTimeframe = previousTimeframe;
            updateTimeframeButtons(previousTimeframe);
            throw error;
        } finally {
            if (requestId === timeframeRequest) {
                updateTimeframeButtons(activeChartTimeframe);
            }
        }

        return;
    }

    const intervals = {
        "1D": "1m",
        "5D": "5m",
        "1M": "1h"
    };

    const interval = intervals[timeframe];

    setText("ta-price-chart-message", `Loading ${timeframe} price history…`);
    setText("ta-volume-message", "Loading trading volume…");

    try {
        const response = await fetch(
            `/api/stocks/intraday/${encodeURIComponent(symbol)}?interval=${interval}`,
            {
                method: "GET",
                credentials: "same-origin",
                headers: { Accept: "application/json" }
            }
        );

        const data = await response.json().catch(() => ({}));

        if (
            requestId !== timeframeRequest ||
            stockRequestId !== activeRequest
        ) {
            return;
        }

        if (!response.ok) {
            if (response.status === 401) {
                throw new Error("Please log in to TaskSpace before using stock analysis.");
            }

            throw new Error(
                data.error || `Intraday history request failed (${response.status}).`
            );
        }

        if (
            data.symbol !== symbol ||
            !Array.isArray(data.history)
        ) {
            throw new Error("The server returned invalid intraday chart data.");
        }

        renderIntradayCharts(data.history, timeframe);
    } catch (error) {
        if (
            requestId !== timeframeRequest ||
            stockRequestId !== activeRequest
        ) {
            return;
        }

        activeChartTimeframe = previousTimeframe;
        updateTimeframeButtons(previousTimeframe);

        setText(
            "ta-price-chart-message",
            error instanceof Error
                ? error.message
                : "Unable to load intraday price history."
        );
    } finally {
        if (
            requestId === timeframeRequest &&
            stockRequestId === activeRequest
        ) {
            updateTimeframeButtons(activeChartTimeframe);
        }
    }
}
function clearCharts(priceMessage, volumeMessage) {
    if (candleSeries) candleSeries.setData([]);
    if (sma20Series) sma20Series.setData([]);
    if (sma50Series) sma50Series.setData([]);
    if (ema20Series) ema20Series.setData([]);
    if (bollingerUpperSeries) bollingerUpperSeries.setData([]);
    if (bollingerLowerSeries) bollingerLowerSeries.setData([]);
    if (volumeSeries) volumeSeries.setData([]);

    setText("ta-price-chart-message", priceMessage);
    setText("ta-volume-message", volumeMessage);
}

function resizeCharts() {
    if (priceChart) {
        const container = el("ta-price-chart");
        priceChart.applyOptions({
            width: container.clientWidth,
            height: container.clientHeight || 280
        });
    }

    if (volumeChart) {
        const container = el("ta-volume-chart");
        volumeChart.applyOptions({
            width: container.clientWidth,
            height: container.clientHeight || 280
        });
    }
}
function renderHistory(history) {
    const tbody = el("ta-history-body");
    tbody.replaceChildren();

    const rows = history.slice(-15).reverse();

    if (!rows.length) {
        const tr = document.createElement("tr");
        const td = document.createElement("td");
        td.colSpan = 6;
        td.textContent = "No historical prices are available.";
        tr.appendChild(td);
        tbody.appendChild(tr);
        return;
    }

    rows.forEach((item) => {
        const tr = document.createElement("tr");
        [
            fmtDate(item.date),
            fmtPrice(item.open),
            fmtPrice(item.high),
            fmtPrice(item.low),
            fmtPrice(item.close),
            fmtVolume(item.volume)
        ].forEach((value) => {
            const td = document.createElement("td");
            td.textContent = value;
            tr.appendChild(td);
        });
        tbody.appendChild(tr);
    });
}

function calculateSignal(data) {
    return calculateTradingSignal(data);
}
/* Approximate levels from local swing highs and lows in the available history. */
function findSupportResistance(history, price) {
    const candles = history.filter((c) =>
        num(c.high) !== null && num(c.low) !== null && num(c.close) !== null
    );

    if (candles.length < 5 || price === null) {
        return { support: null, resistance: null, position: "Insufficient data" };
    }

    const recent = candles.slice(-100);
    const lows = [];
    const highs = [];

    for (let i = 1; i < recent.length - 1; i++) {
        const low = num(recent[i].low);
        const high = num(recent[i].high);

        if (low <= num(recent[i - 1].low) && low <= num(recent[i + 1].low)) {
            lows.push(low);
        }
        if (high >= num(recent[i - 1].high) && high >= num(recent[i + 1].high)) {
            highs.push(high);
        }
    }

    const supports = lows.filter((level) => level <= price).sort((a, b) => b - a);
    const resistances = highs.filter((level) => level >= price).sort((a, b) => a - b);

    /* Fall back to historical extremes if no local swing is on the expected side. */
    const support = supports[0] ??
        Math.min(...recent.map((c) => c.low));
    const resistance = resistances[0] ??
        Math.max(...recent.map((c) => c.high));

    let position = "Between levels";
    if (price < support) position = "Below support";
    else if (price > resistance) position = "Above resistance";
    else if (resistance > support) {
        const relative = (price - support) / (resistance - support);
        if (relative < .25) position = "Near support";
        else if (relative > .75) position = "Near resistance";
    }

    return { support, resistance, position };
}

function detectTrend(data) {
    const history = Array.isArray(data.history) ? data.history : [];
    const closes = history.map((c) => num(c.close)).filter((v) => v !== null);
    const v = getIndicatorValues(data);
    const quote = data.quote || {};
    const price = num(quote.current) ?? (closes.length ? closes[closes.length - 1] : null);

    if (closes.length < 20 || price === null) {
        return { label: "Unclear", tone: "ta-warn", detail: "Not enough historical data." };
    }

    const recent = closes.slice(-20);
    const first = recent[0];
    const last = recent[recent.length - 1];
    const change = first !== 0 ? (last - first) / Math.abs(first) * 100 : 0;

    let votes = 0;
    let count = 0;

    if (v.sma20 !== null) { votes += price >= v.sma20 ? 1 : -1; count++; }
    if (v.sma50 !== null) { votes += price >= v.sma50 ? 1 : -1; count++; }
    if (v.sma20 !== null && v.sma50 !== null) {
        votes += v.sma20 >= v.sma50 ? 1 : -1;
        count++;
    }

    if (change > 1) votes++;
    else if (change < -1) votes--;
    count++;

    if (count && votes >= 2) {
        return { label: "Bullish", tone: "ta-bull", detail: `Recent 20-session price change: ${change.toFixed(2)}%.` };
    }
    if (count && votes <= -2) {
        return { label: "Bearish", tone: "ta-bear", detail: `Recent 20-session price change: ${change.toFixed(2)}%.` };
    }
    return { label: "Sideways / mixed", tone: "ta-warn", detail: `Recent 20-session price change: ${change.toFixed(2)}%; indicators are mixed.` };
}

function renderSignals(data) {
    const result = calculateSignal(data);
    const trend = detectTrend(data);
    const levels = findSupportResistance(
        Array.isArray(data.history) ? data.history : [],
        result.price
    );

    setText("ta-signal", result.signal);
    el("ta-signal").className = `ta-value ${result.tone}`;
    setText("ta-signal-summary", result.summary);
    setText("ta-score", result.score === null ? "Unavailable" : `${result.score > 0 ? "+" : ""}${result.score}/100`);

    const bar = el("ta-score-bar");
    bar.style.width = result.score === null ? "0%" : `${(result.score + 100) / 2}%`;
    bar.style.background = result.score === null ? "#64748b" :
        result.score >= 35 ? "#34d399" :
        result.score <= -35 ? "#fb7185" : "#fbbf24";

    setText("ta-agreement", result.agreement);
    setText("ta-trend", trend.label);
    el("ta-trend").className = `ta-value ${trend.tone}`;
    setText("ta-trend-details", trend.detail);

    const reasonList = el("ta-signal-reasons");
    reasonList.replaceChildren();
    result.reasons.forEach((reason) => addListItem(reasonList, reason));

    setText("ta-support", levels.support === null ? "Unavailable" : fmtPrice(levels.support));
    setText("ta-resistance", levels.resistance === null ? "Unavailable" : fmtPrice(levels.resistance));
    setText("ta-price-position", levels.position);

    setText("ta-support-distance", levels.support !== null && result.price !== null
        ? `${((result.price - levels.support) / result.price * 100).toFixed(2)}% below current price`
        : "Insufficient data");

    setText("ta-resistance-distance", levels.resistance !== null && result.price !== null
        ? `${((levels.resistance - result.price) / result.price * 100).toFixed(2)}% above current price`
        : "Insufficient data");

    renderAlerts(result);
    updatePaperSignalActions(result.signal);
}

function renderAlerts(result) {
    const container = el("ta-alerts");
    container.replaceChildren();
    const alerts = [];
    const v = result.indicators;

    if (v.rsi !== null && v.rsi >= 70) {
        alerts.push({
            level: "warning",
            text: `RSI is ${v.rsi.toFixed(2)} — commonly considered overbought. This is not proof that price will fall.`
        });
    } else if (v.rsi !== null && v.rsi <= 30) {
        alerts.push({
            level: "warning",
            text: `RSI is ${v.rsi.toFixed(2)} — commonly considered oversold. This is not proof that price will rise.`
        });
    } else if (v.rsi !== null) {
        alerts.push({
            level: "positive",
            text: `RSI is ${v.rsi.toFixed(2)}, between the common 30 and 70 alert thresholds.`
        });
    } else {
        alerts.push({
            level: "warning",
            text: "RSI alert unavailable because there is insufficient indicator data."
        });
    }

    if (v.macd !== null && v.signal !== null) {
        if (v.macd > v.signal) {
            alerts.push({ level: "positive", text: "MACD is above its signal line: momentum is bullish by this rule." });
        } else if (v.macd < v.signal) {
            alerts.push({ level: "negative", text: "MACD is below its signal line: momentum is bearish by this rule." });
        } else {
            alerts.push({ level: "warning", text: "MACD and signal line are equal; no directional difference." });
        }
    } else {
        alerts.push({ level: "warning", text: "MACD alert unavailable because there is insufficient indicator data." });
    }

    alerts.forEach((alert) => {
        const box = document.createElement("div");
        box.className = "ta-alert";
        box.dataset.level = alert.level;
        box.textContent = alert.text;
        container.appendChild(box);
    });
}

function renderIndicators(data) {
    const v = getIndicatorValues(data);
    setText("ta-rsi", fmtNum(v.rsi));
    setText("ta-sma20", fmtPrice(v.sma20));
    setText("ta-sma50", fmtPrice(v.sma50));
    setText("ta-ema20", fmtPrice(v.ema20));
    setText("ta-macd", fmtNum(v.macd, 4));
    setText("ta-macd-signal", fmtNum(v.signal, 4));
    setText("ta-macd-histogram", fmtNum(v.histogram, 4));

    let interpretation = "Insufficient data for RSI.";
    if (v.rsi !== null) {
        if (v.rsi >= 70) interpretation = "Often considered overbought.";
        else if (v.rsi <= 30) interpretation = "Often considered oversold.";
        else interpretation = "Between common 30 and 70 thresholds.";
    }
    setText("ta-rsi-interpretation", interpretation);
}

function renderStock(data) {
    const quote = data.quote || {};
    const company = data.company || {};
    const history = Array.isArray(data.history) ? data.history : [];

    currentCurrency = typeof company.currency === "string" &&
        /^[A-Z]{3}$/.test(company.currency) ? company.currency : "USD";

    setText("ta-company-name", `${company.name || data.symbol || "Company"} (${data.symbol || ""})`);
    setText("ta-company-details", [
        company.exchange, company.industry, company.country
    ].filter(Boolean).join(" · ") || "Company details unavailable.");

    setText("ta-price", fmtPrice(quote.current));

    const change = num(quote.change);
    const changePercent = num(quote.changePercent);

    setText("ta-change", change === null ? "Unavailable" :
        `${change > 0 ? "+" : ""}${fmtPrice(change)}`);
    setText("ta-change-percent", changePercent === null ? "Unavailable" :
        `${changePercent > 0 ? "+" : ""}${changePercent.toFixed(2)}%`);

    el("ta-change").classList.toggle("ta-positive", change !== null && change > 0);
    el("ta-change").classList.toggle("ta-negative", change !== null && change < 0);

    setText("ta-day-range", quote.low == null || quote.high == null
        ? "Unavailable" : `${fmtPrice(quote.low)} – ${fmtPrice(quote.high)}`);
    setText("ta-previous-close", fmtPrice(quote.previousClose));

    const status = data.dataStatus || {};
    setText("ta-data-status", [
        status.note,
        status.quoteTimestamp ? `Quote timestamp: ${new Date(status.quoteTimestamp).toLocaleString()}` : ""
    ].filter(Boolean).join(" "));

    renderIndicators(data);
    renderSignals(data);
    renderHistory(history);

    renderCharts(history);
    loadChartTimeframe(activeChartTimeframe);
}

async function loadStock(symbol) {
    const requestId = ++activeRequest;
    ++timeframeRequest;
    activeChartTimeframe = "1D";
    updateTimeframeButtons(activeChartTimeframe);
    clearPreparedPaperOrder("Stock changed. Prepare a new order after analysis finishes.");
    analyzeButton.disabled = true;
    updatePaperSignalActions("HOLD");
    message.textContent = `Loading ${symbol}…`;

    try {
        const response = await fetch(`/api/stocks/${encodeURIComponent(symbol)}`, {
            method: "GET",
            credentials: "same-origin",
            headers: { Accept: "application/json" }
        });

        const data = await response.json().catch(() => ({}));
        if (requestId !== activeRequest) return;

        if (!response.ok) {
            if (response.status === 401) {
                throw new Error("Please log in to TaskSpace before using stock analysis.");
            }
            throw new Error(data.error || `Request failed (${response.status}).`);
        }

        lastStockData = data;
        renderStock(data);
        message.textContent = `Technical analysis loaded for ${data.symbol || symbol}.`;
    } catch (error) {
        if (requestId !== activeRequest) return;

        message.textContent = error instanceof Error ? error.message : "Unable to load stock data.";
        lastStockData = null;
        updatePaperSignalActions("HOLD");
        clearIndicatorDisplays();
        clearCharts("Price history could not be loaded.", "Trading volume could not be loaded.");
        setText("ta-company-name", "Company overview");
        setText("ta-company-details", "Company information unavailable.");
        setText("ta-price", "—");
        setText("ta-change", "—");
        setText("ta-change-percent", "—");
        setText("ta-day-range", "—");
        setText("ta-previous-close", "—");
        setText("ta-data-status", "");
        const tbody = el("ta-history-body");
        tbody.replaceChildren();
        const row = document.createElement("tr");
        const cell = document.createElement("td");
        cell.colSpan = 6;
        cell.textContent = "No price history loaded.";
        row.appendChild(cell);
        tbody.appendChild(row);
    } finally {
        if (requestId === activeRequest) analyzeButton.disabled = false;
    }
}


function renderPaperTradingAccount(account) {
    if (!account || typeof account !== "object") {
        throw new Error("The server returned an invalid account.");
    }

    const cashBalance = Number(account.cashBalance);

    if (!Number.isFinite(cashBalance)) {
        throw new Error("The account cash balance is invalid.");
    }

    setText("ta-paper-account-status", "Account active");
    setText(
        "ta-paper-account-message",
        "Your simulated trading account is ready."
    );

    setText(
        "ta-paper-cash",
        new Intl.NumberFormat(undefined, {
            style: "currency",
            currency: currentCurrency
        }).format(cashBalance)
    );

    el("ta-paper-create-account").disabled = true;
    paperAccountReady = true;
    updatePaperSignalActions();
}

async function loadPaperTradingAccount() {
    const createButton = el("ta-paper-create-account");

    createButton.disabled = true;
    paperAccountReady = false;
    updatePaperSignalActions();
    setText("ta-paper-account-status", "Loading...");
    setText("ta-paper-account-message", "Checking your account.");
    setText("ta-paper-cash", "—");

    try {
        const response = await fetch("/api/paper-trading/account", {
            method: "GET",
            credentials: "same-origin",
            headers: {
                Accept: "application/json"
            }
        });

        const data = await response.json().catch(() => ({}));

        if (response.status === 404) {
            setText("ta-paper-account-status", "No account");
            setText(
                "ta-paper-account-message",
                "Create a paper account to begin simulated trading."
            );
            createButton.disabled = false;
            updatePaperSignalActions();
            return;
        }

        if (response.status === 401) {
            throw new Error("Please log in to TaskSpace first.");
        }

        if (!response.ok) {
            throw new Error(data.error || "Unable to load paper account.");
        }

        renderPaperTradingAccount(data.account);
    } catch (error) {
        paperAccountReady = false;
        updatePaperSignalActions();
        setText("ta-paper-account-status", "Unavailable");
        setText(
            "ta-paper-account-message",
            error instanceof Error ? error.message : "Account loading failed."
        );
        createButton.disabled = true;
    }
}

async function createPaperTradingAccount() {
    const createButton = el("ta-paper-create-account");

    createButton.disabled = true;
    setText("ta-paper-account-message", "Creating your paper account...");

    try {
        const response = await fetch("/api/paper-trading/account", {
            method: "POST",
            credentials: "same-origin",
            headers: {
                Accept: "application/json",
                "Content-Type": "application/json"
            },
            body: JSON.stringify({})
        });

        const data = await response.json().catch(() => ({}));

        if (response.status === 401) {
            throw new Error("Please log in to TaskSpace first.");
        }

        if (response.status === 409 && data.account) {
            renderPaperTradingAccount(data.account);
            setText(
                "ta-paper-account-message",
                "Your existing paper account has been loaded."
            );
            return;
        }

        if (!response.ok) {
            throw new Error(data.error || "Unable to create paper account.");
        }

        renderPaperTradingAccount(data.account);

        setText(
            "ta-paper-account-message",
            "Paper trading account created successfully."
        );
    } catch (error) {
        setText("ta-paper-account-status", "Not available");
        setText(
            "ta-paper-account-message",
            error instanceof Error ? error.message : "Account creation failed."
        );

        createButton.disabled = false;
    }
}

el("ta-timeframe-controls")?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-ta-timeframe]");
    if (!button || button.disabled) return;

    loadChartTimeframe(button.dataset.taTimeframe);
});
el("ta-paper-create-account").addEventListener(
    "click",
    createPaperTradingAccount
);

el("ta-prepare-buy").addEventListener("click", () => {
    preparePaperOrder("BUY");
});

el("ta-prepare-sell").addEventListener("click", () => {
    preparePaperOrder("SELL");
});
el("ta-paper-side").addEventListener("change", () => {
    el("ta-paper-confirm").checked = false;
    pendingPaperOrderId = null;
    pendingPaperOrderKey = null;
    updatePaperOrderControls();
});

el("ta-paper-quantity").addEventListener("input", () => {
    el("ta-paper-confirm").checked = false;
    pendingPaperOrderId = null;
    pendingPaperOrderKey = null;
    updatePaperOrderControls();
});

el("ta-paper-confirm").addEventListener("change", updatePaperOrderControls);
el("ta-paper-submit").addEventListener("click", submitPaperOrder);

form.addEventListener("submit", (event) => {
    event.preventDefault();
    const symbol = symbolInput.value.trim().toUpperCase();

    if (!/^[A-Z0-9.^_-]{1,20}$/.test(symbol)) {
        message.textContent = "Enter a valid ticker symbol.";
        return;
    }

    symbolInput.value = symbol;
    loadStock(symbol);
});

window.addEventListener("resize", () => {
    clearTimeout(resizeTimeout);
    resizeTimeout = setTimeout(() => {
        resizeCharts();
    }, 200);
});

const requestedSymbol = (
    new URLSearchParams(window.location.search).get("symbol") || "AAPL"
).trim().toUpperCase();

const initialSymbol = /^[A-Z0-9.^_-]{1,20}$/.test(requestedSymbol)
    ? requestedSymbol
    : "AAPL";

symbolInput.value = initialSymbol;

loadPaperTradingAccount();
loadStock(initialSymbol);
