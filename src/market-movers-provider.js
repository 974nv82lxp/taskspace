import { buildMarketMovers } from "./market-movers.js";

const DEFAULT_LIMIT = 20;
const DEFAULT_SCREEN_COUNT = 100;
const MAX_SCREEN_COUNT = 250;

export async function fetchUsMarketMovers(
    yahooFinance,
    options = {}
) {
    if (!yahooFinance || typeof yahooFinance.screener !== "function") {
        throw new TypeError("A Yahoo Finance screener client is required.");
    }

    const limit = options.limit ?? DEFAULT_LIMIT;
    const count = options.count ?? DEFAULT_SCREEN_COUNT;

    if (
        !Number.isInteger(count) ||
        count < 1 ||
        count > MAX_SCREEN_COUNT
    ) {
        throw new RangeError(
            `Screen count must be an integer between 1 and ${MAX_SCREEN_COUNT}.`
        );
    }

    const screenOptions = {
        count,
        region: "US",
        lang: "en-US"
    };

    const [gainersResult, losersResult] = await Promise.all([
        yahooFinance.screener("day_gainers", screenOptions),
        yahooFinance.screener("day_losers", screenOptions)
    ]);

    if (
        !Array.isArray(gainersResult?.quotes) ||
        !Array.isArray(losersResult?.quotes)
    ) {
        throw new Error(
            "Yahoo Finance returned an invalid Market Movers response."
        );
    }

    const quotes = [
        ...gainersResult.quotes,
        ...losersResult.quotes
    ];

    const movers = buildMarketMovers(quotes, { limit });

    return {
        source: "Yahoo Finance",
        market: "USA",
        region: "United States",
        universe: "Yahoo Finance predefined day_gainers and day_losers screens",
        coverageNote:
            "Screened results, not an exhaustive ranking of every US-listed stock.",
        generatedAt: new Date().toISOString(),
        screenCount: count,
        ...movers
    };
}
