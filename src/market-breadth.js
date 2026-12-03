export function calculateMarketBreadth(quotes, reportedTotal) {
    if (!Array.isArray(quotes)) {
        throw new TypeError("Quotes must be an array.");
    }

    if (!Number.isInteger(reportedTotal) || reportedTotal < 0) {
        throw new TypeError("Reported total must be a non-negative integer.");
    }

    let advancing = 0;
    let declining = 0;
    let unchanged = 0;
    let validStocks = 0;

    for (const quote of quotes) {
        const changePercent = quote?.regularMarketChangePercent;

        if (typeof changePercent !== "number" || !Number.isFinite(changePercent)) {
            continue;
        }

        validStocks++;

        if (changePercent > 0) advancing++;
        else if (changePercent < 0) declining++;
        else unchanged++;
    }

    return {
        validStocks,
        coveragePercent: reportedTotal > 0
            ? Number(((validStocks / reportedTotal) * 100).toFixed(2))
            : null,
        advancing,
        declining,
        unchanged,
        percentageAdvancing: validStocks > 0
            ? Number(((advancing / validStocks) * 100).toFixed(2))
            : null,
        advanceDeclineRatio: declining > 0
            ? Number((advancing / declining).toFixed(2))
            : null
    };
}
