
"use strict";

const form = document.getElementById("ta-search-form");
const symbolInput = document.getElementById("ta-symbol");
const analyzeButton = document.getElementById("ta-analyze-button");
const message = document.getElementById("ta-message");

let currentCurrency = "USD";
let activeRequest = 0;
let lastStockData = null;
let resizeTimeout;

let priceChart = null;
let volumeChart = null;
let candleSeries = null;
let sma20Series = null;
let sma50Series = null;
let ema20Series = null;
let volumeSeries = null;
let syncingCharts = false;

function el(id) {
    return document.getElementById(id);
}

function setText(id, value) {
    el(id).textContent = value;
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

    el("ta-toggle-sma20").addEventListener("change", (event) => {
        sma20Series.applyOptions({ visible: event.target.checked });
    });

    el("ta-toggle-sma50").addEventListener("change", (event) => {
        sma50Series.applyOptions({ visible: event.target.checked });
    });

    el("ta-toggle-ema20").addEventListener("change", (event) => {
        ema20Series.applyOptions({ visible: event.target.checked });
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

function clearCharts(priceMessage, volumeMessage) {
    if (candleSeries) candleSeries.setData([]);
    if (sma20Series) sma20Series.setData([]);
    if (sma50Series) sma50Series.setData([]);
    if (ema20Series) ema20Series.setData([]);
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

/* Use only the indicator fields returned by the existing stock API. */
function getIndicatorValues(data) {
    const indicators = data.indicators || {};
    const macd = indicators.macd || {};

    return {
        rsi: num(indicators.rsi14),
        sma20: num(indicators.sma20),
        sma50: num(indicators.sma50),
        ema20: num(indicators.ema20),
        macd: num(macd.macd),
        signal: num(macd.signal),
        histogram: num(macd.histogram)
    };
}

function addListItem(list, text, className) {
    const li = document.createElement("li");
    li.textContent = text;
    if (className) li.className = className;
    list.appendChild(li);
}

function calculateSignal(data) {
    const v = getIndicatorValues(data);
    const quote = data.quote || {};
    const history = Array.isArray(data.history) ? data.history : [];
    const price = num(quote.current) ??
        (history.length ? num(history[history.length - 1].close) : null);

    let score = 0;
    let possibleWeight = 0;
    let bullishRules = 0;
    let bearishRules = 0;
    const reasons = [];

    function rule(name, weight, bullish, explanation) {
        possibleWeight += weight;
        score += bullish ? weight : -weight;
        if (bullish) bullishRules++;
        else bearishRules++;
        reasons.push(`${name}: ${explanation}`);
    }

    if (v.rsi !== null) {
        if (v.rsi < 30) {
            possibleWeight += 2;
            score += 1;
            reasons.push("RSI: oversold reading; this can precede a bounce but may persist in a downtrend.");
        } else if (v.rsi > 70) {
            possibleWeight += 2;
            score -= 1;
            reasons.push("RSI: overbought reading; momentum may be stretched, but strong uptrends can remain overbought.");
        } else if (v.rsi >= 50) {
            rule("RSI", 2, true, `RSI ${v.rsi.toFixed(1)} is at or above 50.`);
        } else {
            rule("RSI", 2, false, `RSI ${v.rsi.toFixed(1)} is below 50.`);
        }
    } else {
        reasons.push("RSI: unavailable; excluded from the score.");
    }

    if (price !== null && v.sma20 !== null) {
        rule("Price vs SMA20", 2, price >= v.sma20,
            `price ${price >= v.sma20 ? "is above or equal to" : "is below"} SMA20.`);
    } else reasons.push("Price vs SMA20: insufficient data.");

    if (v.sma20 !== null && v.sma50 !== null) {
        rule("SMA20 vs SMA50", 2, v.sma20 >= v.sma50,
            `SMA20 is ${v.sma20 >= v.sma50 ? "above or equal to" : "below"} SMA50.`);
    } else reasons.push("SMA20 vs SMA50: insufficient data.");

    if (price !== null && v.ema20 !== null) {
        rule("Price vs EMA20", 1, price >= v.ema20,
            `price ${price >= v.ema20 ? "is above or equal to" : "is below"} EMA20.`);
    } else reasons.push("Price vs EMA20: insufficient data.");

    if (v.macd !== null && v.signal !== null) {
        rule("MACD", 2, v.macd >= v.signal,
            `MACD is ${v.macd >= v.signal ? "above or equal to" : "below"} its signal line.`);
    } else reasons.push("MACD: insufficient data.");

    if (v.histogram !== null) {
        rule("MACD histogram", 1, v.histogram >= 0,
            `histogram is ${v.histogram >= 0 ? "non-negative" : "negative"}.`);
    } else reasons.push("MACD histogram: unavailable.");

    const normalized = possibleWeight ? Math.round(score / possibleWeight * 100) : null;
    let signal = "HOLD";
    let tone = "ta-warn";
    let summary = "Mixed or insufficient evidence. Consider waiting for clearer confirmation.";

    if (normalized !== null && normalized >= 35) {
        signal = "BUY BIAS";
        tone = "ta-bull";
        summary = "The available rules lean bullish. This is not a recommendation or a guarantee.";
    } else if (normalized !== null && normalized <= -35) {
        signal = "SELL BIAS";
        tone = "ta-bear";
        summary = "The available rules lean bearish. This is not a recommendation or a guarantee.";
    } else if (normalized === null) {
        summary = "Not enough indicator data to calculate a meaningful score.";
    }

    const agreementTotal = bullishRules + bearishRules;
    const agreement = agreementTotal
        ? `${Math.round(Math.max(bullishRules, bearishRules) / agreementTotal * 100)}% rule agreement`
        : "Insufficient data";

    return { signal, tone, summary, score: normalized, reasons, agreement, price, indicators: v };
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
}

async function loadStock(symbol) {
    const requestId = ++activeRequest;
    analyzeButton.disabled = true;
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

loadStock("AAPL");
