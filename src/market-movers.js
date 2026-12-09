const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

function normalizeMarketTime(value) {
    if (value instanceof Date) {
        return Number.isFinite(value.getTime())
            ? value.toISOString()
            : null;
    }

    if (typeof value === "number" && Number.isFinite(value)) {
        const milliseconds = value < 100000000000
            ? value * 1000
            : value;

        const date = new Date(milliseconds);

        return Number.isFinite(date.getTime())
            ? date.toISOString()
            : null;
    }

    if (typeof value === "string" && value.trim()) {
        const date = new Date(value);

        return Number.isFinite(date.getTime())
            ? date.toISOString()
            : null;
    }

    return null;
}

function normalizeQuote(quote) {
    if (!quote || typeof quote !== "object") {
        return null;
    }

    const symbol = typeof quote.symbol === "string"
        ? quote.symbol.trim().toUpperCase()
        : "";

    const price = quote.regularMarketPrice;
    const changePercent = quote.regularMarketChangePercent;

    if (
        !symbol ||
        typeof price !== "number" ||
        !Number.isFinite(price) ||
        price <= 0 ||
        typeof changePercent !== "number" ||
        !Number.isFinite(changePercent)
    ) {
        return null;
    }

    const volume = quote.regularMarketVolume;
    const delay = quote.exchangeDataDelayedBy;

    return {
        symbol,
        name:
            typeof quote.shortName === "string" && quote.shortName.trim()
                ? quote.shortName.trim()
                : typeof quote.longName === "string" && quote.longName.trim()
                    ? quote.longName.trim()
                    : symbol,
        price,
        change: typeof quote.regularMarketChange === "number" &&
            Number.isFinite(quote.regularMarketChange)
                ? quote.regularMarketChange
                : null,
        changePercent,
        volume: typeof volume === "number" &&
            Number.isFinite(volume) &&
            volume >= 0
                ? volume
                : null,
        currency:
            typeof quote.currency === "string"
                ? quote.currency
                : null,
        exchange:
            typeof quote.exchange === "string"
                ? quote.exchange
                : null,
        delayMinutes: typeof delay === "number" &&
            Number.isFinite(delay) &&
            delay >= 0
                ? delay
                : null,
        marketTime: normalizeMarketTime(quote.regularMarketTime)
    };
}

export function buildMarketMovers(quotes, options = {}) {
    if (!Array.isArray(quotes)) {
        throw new TypeError("Market quotes must be an array.");
    }

    const limit = options.limit ?? DEFAULT_LIMIT;

    if (
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > MAX_LIMIT
    ) {
        throw new RangeError(
            `Market movers limit must be an integer between 1 and ${MAX_LIMIT}.`
        );
    }

    const uniqueQuotes = new Map();

    for (const quote of quotes) {
        const normalized = normalizeQuote(quote);

        if (normalized && !uniqueQuotes.has(normalized.symbol)) {
            uniqueQuotes.set(normalized.symbol, normalized);
        }
    }

    const validQuotes = [...uniqueQuotes.values()];

    const gainers = validQuotes
        .filter((quote) => quote.changePercent > 0)
        .sort((a, b) =>
            b.changePercent - a.changePercent ||
            a.symbol.localeCompare(b.symbol)
        )
        .slice(0, limit);

    const losers = validQuotes
        .filter((quote) => quote.changePercent < 0)
        .sort((a, b) =>
            a.changePercent - b.changePercent ||
            a.symbol.localeCompare(b.symbol)
        )
        .slice(0, limit);

    return {
        eligibleStocks: validQuotes.length,
        advancingCount: validQuotes.filter(
            (quote) => quote.changePercent > 0
        ).length,
        decliningCount: validQuotes.filter(
            (quote) => quote.changePercent < 0
        ).length,
        unchangedCount: validQuotes.filter(
            (quote) => quote.changePercent === 0
        ).length,
        gainers,
        losers
    };
}
