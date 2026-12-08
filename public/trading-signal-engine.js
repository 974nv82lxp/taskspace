"use strict";

function numericValue(value) {
    return typeof value === "number" && Number.isFinite(value)
        ? value
        : null;
}

function getIndicatorValues(data) {
    const indicators = data?.indicators || {};
    const macd = indicators.macd || {};

    return {
        rsi: numericValue(indicators.rsi14),
        sma20: numericValue(indicators.sma20),
        sma50: numericValue(indicators.sma50),
        ema20: numericValue(indicators.ema20),
        macd: numericValue(macd.macd),
        signal: numericValue(macd.signal),
        histogram: numericValue(macd.histogram)
    };
}

function calculateTradingSignal(data) {
    const v = getIndicatorValues(data || {});
    const quote = data?.quote || {};
    const history = Array.isArray(data?.history) ? data.history : [];

    const price = numericValue(quote.current) ??
        (history.length
            ? numericValue(history[history.length - 1]?.close)
            : null);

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
            reasons.push(
                "RSI: oversold reading; this can precede a bounce but may persist in a downtrend."
            );
        } else if (v.rsi > 70) {
            possibleWeight += 2;
            score -= 1;
            reasons.push(
                "RSI: overbought reading; momentum may be stretched, but strong uptrends can remain overbought."
            );
        } else if (v.rsi >= 50) {
            rule("RSI", 2, true,
                `RSI ${v.rsi.toFixed(1)} is at or above 50.`);
        } else {
            rule("RSI", 2, false,
                `RSI ${v.rsi.toFixed(1)} is below 50.`);
        }
    } else {
        reasons.push("RSI: unavailable; excluded from the score.");
    }

    if (price !== null && v.sma20 !== null) {
        rule(
            "Price vs SMA20",
            2,
            price >= v.sma20,
            `price ${price >= v.sma20 ? "is above or equal to" : "is below"} SMA20.`
        );
    } else {
        reasons.push("Price vs SMA20: insufficient data.");
    }

    if (v.sma20 !== null && v.sma50 !== null) {
        rule(
            "SMA20 vs SMA50",
            2,
            v.sma20 >= v.sma50,
            `SMA20 is ${v.sma20 >= v.sma50 ? "above or equal to" : "below"} SMA50.`
        );
    } else {
        reasons.push("SMA20 vs SMA50: insufficient data.");
    }

    if (price !== null && v.ema20 !== null) {
        rule(
            "Price vs EMA20",
            1,
            price >= v.ema20,
            `price ${price >= v.ema20 ? "is above or equal to" : "is below"} EMA20.`
        );
    } else {
        reasons.push("Price vs EMA20: insufficient data.");
    }

    if (v.macd !== null && v.signal !== null) {
        rule(
            "MACD",
            2,
            v.macd >= v.signal,
            `MACD is ${v.macd >= v.signal ? "above or equal to" : "below"} its signal line.`
        );
    } else {
        reasons.push("MACD: insufficient data.");
    }

    if (v.histogram !== null) {
        rule(
            "MACD histogram",
            1,
            v.histogram >= 0,
            `histogram is ${v.histogram >= 0 ? "non-negative" : "negative"}.`
        );
    } else {
        reasons.push("MACD histogram: unavailable.");
    }

    const normalized = possibleWeight
        ? Math.round(score / possibleWeight * 100)
        : null;

    let signal = "HOLD";
    let tone = "ta-warn";
    let summary =
        "Mixed or insufficient evidence. Consider waiting for clearer confirmation.";

    if (normalized !== null && normalized >= 35) {
        signal = "BUY BIAS";
        tone = "ta-bull";
        summary =
            "The available rules lean bullish. This is not a recommendation or a guarantee.";
    } else if (normalized !== null && normalized <= -35) {
        signal = "SELL BIAS";
        tone = "ta-bear";
        summary =
            "The available rules lean bearish. This is not a recommendation or a guarantee.";
    } else if (normalized === null) {
        summary =
            "Not enough indicator data to calculate a meaningful score.";
    }

    const agreementTotal = bullishRules + bearishRules;
    const agreement = agreementTotal
        ? `${Math.round(
            Math.max(bullishRules, bearishRules) / agreementTotal * 100
        )}% rule agreement`
        : "Insufficient data";

    return {
        signal,
        tone,
        summary,
        score: normalized,
        reasons,
        agreement,
        price,
        indicators: v
    };
}

const tradingSignalEngine = Object.freeze({
    getIndicatorValues,
    calculateTradingSignal
});

globalThis.TaskSpaceTradingSignalEngine = tradingSignalEngine;

export {
    getIndicatorValues,
    calculateTradingSignal
};
