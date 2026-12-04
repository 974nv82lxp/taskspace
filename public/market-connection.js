const FEED_KEYS = ["quote", "daily", "intraday"];

const STALE_AFTER = {
    quote: 90_000,
    daily: 10 * 60 * 1000,
    intraday: 90_000
};

export function getFeedStatus(feed, staleAfter, now = Date.now()) {
    if (!feed || typeof feed !== "object") {
        return "Waiting";
    }

    const updatedAt = Number.isFinite(feed.updatedAt) && feed.updatedAt > 0
        ? feed.updatedAt
        : 0;

    if (!updatedAt) {
        return "Waiting";
    }

    const failures = Number.isInteger(feed.failures) && feed.failures > 0
        ? feed.failures
        : 0;

    const age = Math.max(0, now - updatedAt);

    if (failures >= 3) {
        return "Unavailable";
    }

    if (failures > 0 || age > staleAfter) {
        return "Delayed";
    }

    return "Active";
}

export function getMarketConnectionStatus(monitor, now = Date.now(), interval = "1d") {
    if (!monitor || typeof monitor !== "object") {
        return { label: "Waiting for data", state: "pending" };
    }

    // Daily charts require quotes and daily candles.
    // Intraday charts require quotes and intraday candles.
    const requiredFeedKeys = interval === "1d"
        ? ["quote", "daily"]
        : ["quote", "intraday"];

    const feeds = requiredFeedKeys.map((key) => ({
        key,
        data: monitor[key],
        status: getFeedStatus(monitor[key], STALE_AFTER[key], now)
    }));

    const hasAnySuccess = feeds.some((feed) =>
        Number.isFinite(feed.data?.updatedAt) && feed.data.updatedAt > 0
    );

    if (!hasAnySuccess) {
        const hasFailures = feeds.some((feed) =>
            Number.isInteger(feed.data?.failures) && feed.data.failures > 0
        );

        return hasFailures
            ? { label: "Connection error", state: "error" }
            : { label: "Waiting for data", state: "pending" };
    }

    const activeCount = feeds.filter((feed) => feed.status === "Active").length;
    const delayedCount = feeds.filter((feed) => feed.status === "Delayed").length;
    const unavailableCount = feeds.filter((feed) => feed.status === "Unavailable").length;

    const staleOrUnavailableCount = feeds.filter((feed) => {
        const updatedAt = feed.data?.updatedAt;

        if (!Number.isFinite(updatedAt) || updatedAt <= 0) {
            return false;
        }

        const age = Math.max(0, now - updatedAt);

        return feed.status === "Unavailable" || age > STALE_AFTER[feed.key];
    }).length;

    if (staleOrUnavailableCount === requiredFeedKeys.length) {
        return { label: "Disconnected", state: "disconnected" };
    }

    if (unavailableCount > 0) {
        return { label: "Degraded", state: "degraded" };
    }

    if (delayedCount > 0 || activeCount < requiredFeedKeys.length) {
        return { label: "Delayed", state: "delayed" };
    }

    return { label: "Connected", state: "connected" };
}

export { STALE_AFTER };
