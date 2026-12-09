
import express from "express";
import db from "./db.js";
import YahooFinance from "yahoo-finance2";
import { calculateMarketBreadth } from "./market-breadth.js";
import { fetchUsMarketMovers } from "./market-movers-provider.js";

const router = express.Router();

const FINNHUB_BASE_URL = "https://finnhub.io/api/v1";
const SYMBOL_PATTERN = /^[A-Z0-9.^_-]{1,20}$/;
const MARKET_OVERVIEW_CACHE_TTL_MS = 45 * 1000;
const MARKET_BREADTH_CACHE_TTL_MS = 60 * 1000;
const MARKET_MOVERS_CACHE_TTL_MS = 60 * 1000;
const MARKET_BREADTH_PAGE_SIZE = 250;
const MARKET_BREADTH_MAX_SYMBOLS = 5000;
const INTRADAY_CACHE_TTL_MS = 30 * 1000;
const INTRADAY_MAX_CACHE_ENTRIES = 100;
const DAILY_CACHE_TTL_MS = 5 * 60 * 1000;
const DAILY_MAX_CACHE_ENTRIES = 100;

let marketBreadthCache = null;
let marketBreadthInFlight = null;
let marketMoversCache = null;
let marketMoversInFlight = null;
let intradayCache = new Map();
let dailyCache = new Map();

const MARKET_OVERVIEW_INDICES = [
    { symbol: "^GSPC", name: "S&P 500", region: "United States" },
    { symbol: "^IXIC", name: "Nasdaq Composite", region: "United States" },
    { symbol: "^DJI", name: "Dow Jones Industrial Average", region: "United States" },
    { symbol: "^GDAXI", name: "DAX", region: "Germany" }
];

let marketOverviewCache = null;
let marketOverviewInFlight = null;

db.exec(`
    CREATE TABLE IF NOT EXISTS stock_watchlist (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        symbol TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (
            strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        ),
        UNIQUE (user_id, symbol),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_stock_watchlist_user
    ON stock_watchlist(user_id);
`);


async function getOptionalCashFlow(symbol) {
    const yahooFinance = new YahooFinance();

    const validNumber = (value) =>
        typeof value === "number" && Number.isFinite(value);

    const toDateKey = (value) => {
        if (value instanceof Date && !Number.isNaN(value.getTime())) {
            return value.toISOString().slice(0, 10);
        }

        if (typeof value === "number" && Number.isFinite(value)) {
            const date = new Date(value * 1000);
            return Number.isNaN(date.getTime())
                ? null
                : date.toISOString().slice(0, 10);
        }

        if (typeof value === "string" && value.length >= 10) {
            return value.slice(0, 10);
        }

        return null;
    };

    // Keep the existing trailing cash-flow history for the other analyses.
    let rows = [];

    try {
        const result = await yahooFinance.fundamentalsTimeSeries(
            symbol,
            {
                period1: "2020-01-01",
                type: "trailing",
                module: "cash-flow"
            },
            { validateResult: false }
        );

        if (Array.isArray(result)) {
            rows = result;
        }
    } catch {
        // Annual FCFF retrieval is attempted independently below.
    }

    const periods = rows
        .map((row) => {
            const date = toDateKey(row?.date);

            const operatingCashFlow = validNumber(row?.operatingCashFlow)
                ? row.operatingCashFlow
                : null;

            const capitalExpenditure = validNumber(row?.capitalExpenditure)
                ? row.capitalExpenditure
                : null;

            const reportedFreeCashFlow = validNumber(row?.freeCashFlow)
                ? row.freeCashFlow
                : null;

            const freeCashFlow = reportedFreeCashFlow !== null
                ? reportedFreeCashFlow
                : operatingCashFlow !== null && capitalExpenditure !== null
                    ? operatingCashFlow + capitalExpenditure
                    : null;

            const netIncome = validNumber(
                row?.netIncomeFromContinuingOperations
            )
                ? row.netIncomeFromContinuingOperations
                : null;

            return {
                date,
                operatingCashFlow,
                capitalExpenditure,
                freeCashFlow,
                netIncome
            };
        })
        .filter((period) =>
            period.date &&
            (
                period.operatingCashFlow !== null ||
                period.capitalExpenditure !== null ||
                period.freeCashFlow !== null ||
                period.netIncome !== null
            )
        )
        .sort((a, b) => b.date.localeCompare(a.date))
        .slice(0, 8);

    // Retrieve annual income-statement and cash-flow data independently
    // from the trailing history above.
    let annualFinancialRows = [];
    let annualCashFlowRows = [];

    const annualResults = await Promise.allSettled([
        yahooFinance.fundamentalsTimeSeries(
            symbol,
            {
                period1: "2020-01-01",
                type: "annual",
                module: "financials"
            },
            { validateResult: false }
        ),
        yahooFinance.fundamentalsTimeSeries(
            symbol,
            {
                period1: "2020-01-01",
                type: "annual",
                module: "cash-flow"
            },
            { validateResult: false }
        )
    ]);

    if (
        annualResults[0].status === "fulfilled" &&
        Array.isArray(annualResults[0].value)
    ) {
        annualFinancialRows = annualResults[0].value;
    }

    if (
        annualResults[1].status === "fulfilled" &&
        Array.isArray(annualResults[1].value)
    ) {
        annualCashFlowRows = annualResults[1].value;
    }

    // Match income-statement and cash-flow figures by the exact fiscal date.
    const financialByDate = new Map();

    for (const row of annualFinancialRows) {
        const date = toDateKey(row?.date);

        if (date) {
            financialByDate.set(date, row);
        }
    }

    const annualFCFFCandidates = [];

    for (const cashRow of annualCashFlowRows) {
        const date = toDateKey(cashRow?.date);
        const financialRow = date
            ? financialByDate.get(date)
            : null;

        if (!date || !financialRow) {
            continue;
        }

        const ebit = validNumber(financialRow.EBIT)
            ? financialRow.EBIT
            : validNumber(financialRow.operatingIncome)
                ? financialRow.operatingIncome
                : null;

        let taxRate = null;

        if (
            validNumber(financialRow.taxRateForCalcs) &&
            financialRow.taxRateForCalcs >= 0 &&
            financialRow.taxRateForCalcs <= 1
        ) {
            taxRate = financialRow.taxRateForCalcs;
        } else if (
            validNumber(financialRow.taxProvision) &&
            validNumber(financialRow.pretaxIncome) &&
            financialRow.pretaxIncome > 0
        ) {
            const calculatedTaxRate =
                financialRow.taxProvision / financialRow.pretaxIncome;

            if (
                Number.isFinite(calculatedTaxRate) &&
                calculatedTaxRate >= 0 &&
                calculatedTaxRate <= 1
            ) {
                taxRate = calculatedTaxRate;
            }
        }

        const depreciationAndAmortization =
            validNumber(cashRow.depreciationAndAmortization)
                ? cashRow.depreciationAndAmortization
                : validNumber(cashRow.depreciationAmortizationDepletion)
                    ? cashRow.depreciationAmortizationDepletion
                    : null;

        const capitalExpenditure = validNumber(cashRow.capitalExpenditure)
            ? cashRow.capitalExpenditure
            : null;

        const changeInWorkingCapital =
            validNumber(cashRow.changeInWorkingCapital)
                ? cashRow.changeInWorkingCapital
                : null;

        // Do not calculate FCFF from incomplete annual statements.
        if (
            ebit === null ||
            taxRate === null ||
            depreciationAndAmortization === null ||
            capitalExpenditure === null ||
            changeInWorkingCapital === null
        ) {
            continue;
        }

        // Yahoo reports capital expenditure and working-capital changes
        // as signed cash-flow impacts. Keep those signs as reported.
        const value =
            ebit * (1 - taxRate) +
            depreciationAndAmortization +
            capitalExpenditure +
            changeInWorkingCapital;

        if (!Number.isFinite(value)) {
            continue;
        }

        annualFCFFCandidates.push({
            date,
            value,
            components: {
                ebit,
                taxRate,
                depreciationAndAmortization,
                capitalExpenditure,
                changeInWorkingCapital
            }
        });
    }

    annualFCFFCandidates.sort((a, b) =>
        b.date.localeCompare(a.date)
    );

    const latestFCFF = annualFCFFCandidates[0] || null;

    const fcff = latestFCFF
        ? {
            available: true,
            source: "Yahoo Finance",
            date: latestFCFF.date,
            value: latestFCFF.value,
            components: latestFCFF.components,
            method: "EBIT × (1 − tax rate) + depreciation and amortization + capital expenditure + change in working capital",
            message: "Calculated from matching annual income-statement and cash-flow figures. Review the reported components and accounting sign conventions."
        }
        : {
            available: false,
            source: "Yahoo Finance",
            date: null,
            value: null,
            components: null,
            method: null,
            message: "Annual FCFF could not be calculated because matching annual statement data or required components were unavailable."
        };

    return {
        available: periods.length > 0 || fcff.available,
        source: "Yahoo Finance",
        currency: null,
        periods,
        fcff,
        message: periods.length > 0 || fcff.available
            ? null
            : "No usable cash-flow or annual FCFF figures were returned."
    };
}
async function getOptionalBalanceSheet(symbol) {
    try {
        const yahooFinance = new YahooFinance();

        const rows = await yahooFinance.fundamentalsTimeSeries(
            symbol,
            {
                period1: "2020-01-01",
                type: "quarterly",
                module: "balance-sheet"
            },
            { validateResult: false }
        );

        const validNumber = (value) =>
            typeof value === "number" && Number.isFinite(value);

        if (!Array.isArray(rows) || rows.length === 0) {
            return {
                available: false,
                source: "Yahoo Finance",
                date: null,
                netDebt: null,
                sharesOutstanding: null
            };
        }

        const latest = rows
            .filter(row => row?.date)
            .sort((a, b) =>
                new Date(b.date).getTime() - new Date(a.date).getTime()
            )[0];

        if (!latest) {
            return {
                available: false,
                source: "Yahoo Finance",
                date: null,
                netDebt: null,
                sharesOutstanding: null
            };
        }

        let totalDebt = null;

        if (validNumber(latest.totalDebt) && latest.totalDebt >= 0) {
            totalDebt = latest.totalDebt;
        }

        let netDebt = null;

        if (validNumber(latest.netDebt)) {
            netDebt = latest.netDebt;
        } else if (
            validNumber(latest.totalDebt) &&
            validNumber(latest.cashAndCashEquivalents)
        ) {
            netDebt =
                latest.totalDebt - latest.cashAndCashEquivalents;
        }

        const sharesOutstanding =
            validNumber(latest.ordinarySharesNumber) &&
            latest.ordinarySharesNumber > 0
                ? latest.ordinarySharesNumber
                : null;

        return {
            available:
                totalDebt !== null ||
                netDebt !== null ||
                sharesOutstanding !== null,
            source: "Yahoo Finance",
            date: latest.date instanceof Date
                ? latest.date.toISOString().slice(0, 10)
                : String(latest.date).slice(0, 10),
            totalDebt,
            netDebt,
            sharesOutstanding
        };
    } catch {
        return {
            available: false,
            source: "Yahoo Finance",
            date: null,
            totalDebt: null,
            netDebt: null,
            sharesOutstanding: null
        };
    }
}
function requireAuth(req, res, next) {
    if (!req.session?.userId) {
        return res.status(401).json({
            error: "Please log in to use stock analysis."
        });
    }

    next();
}

function normalizeSymbol(value) {
    if (typeof value !== "string") return null;

    const symbol = value.trim().toUpperCase();

    return SYMBOL_PATTERN.test(symbol) ? symbol : null;
}

function getApiKey() {
    const key = process.env.FINNHUB_API_KEY;

    if (!key || !key.trim()) {
        const error = new Error(
            "Finnhub is not configured. Add FINNHUB_API_KEY to your .env file."
        );
        error.status = 503;
        throw error;
    }

    return key.trim();
}

async function finnhubRequest(endpoint, parameters = {}) {
    const url = new URL(`${FINNHUB_BASE_URL}${endpoint}`);
    url.searchParams.set("token", getApiKey());

    for (const [key, value] of Object.entries(parameters)) {
        url.searchParams.set(key, String(value));
    }

    const response = await fetch(url, {
        signal: AbortSignal.timeout(12000)
    });

    if (response.status === 401) {
        const error = new Error(
            "Finnhub authentication failed. Check your API key."
        );
        error.status = 502;
        throw error;
    }

    if (response.status === 403) {
        const error = new Error(
            `Finnhub denied access to ${endpoint}. Check your API permissions and plan.`
        );
        error.status = 502;
        throw error;
    }

    if (response.status === 429) {
        const error = new Error(
            "Finnhub rate limit reached. Please wait and try again."
        );
        error.status = 429;
        throw error;
    }

    if (!response.ok) {
        const error = new Error(
            `Finnhub request to ${endpoint} failed with HTTP ${response.status}.`
        );
        error.status = 502;
        throw error;
    }

    return response.json();
}

export async function getFinnhubQuote(symbol) {
    const normalizedSymbol = normalizeSymbol(symbol);

    if (!normalizedSymbol) {
        const error = new Error("Invalid stock symbol.");
        error.status = 400;
        throw error;
    }

    const quote = await finnhubRequest("/quote", {
        symbol: normalizedSymbol
    });

    const price = Number(quote?.c);

    if (!Number.isFinite(price) || price <= 0) {
        const error = new Error(
            `Finnhub returned no valid current price for ${normalizedSymbol}.`
        );
        error.status = 502;
        throw error;
    }

    const optionalNumber = (value) =>
        value !== null &&
        value !== undefined &&
        Number.isFinite(Number(value))
            ? Number(value)
            : null;

    return {
        symbol: normalizedSymbol,
        price,
        change: optionalNumber(quote?.d),
        changePercent: optionalNumber(quote?.dp),
        open: optionalNumber(quote?.o),
        previousClose: optionalNumber(quote?.pc),
        high: optionalNumber(quote?.h),
        low: optionalNumber(quote?.l),
        timestamp: Number.isFinite(Number(quote?.t)) && Number(quote.t) > 0
            ? new Date(Number(quote.t) * 1000).toISOString()
            : null
    };
}
function calculateSMA(values, period) {
    if (values.length < period) return null;

    const recent = values.slice(-period);

    return recent.reduce((sum, value) => sum + value, 0) / period;
}

function calculateEMA(values, period) {
    if (values.length < period) return [];

    const multiplier = 2 / (period + 1);
    const output = [];

    let ema = values.slice(0, period)
        .reduce((sum, value) => sum + value, 0) / period;

    output[period - 1] = ema;

    for (let index = period; index < values.length; index += 1) {
        ema = (values[index] - ema) * multiplier + ema;
        output[index] = ema;
    }

    return output;
}

function calculateRSI(values, period = 14) {
    if (values.length <= period) return null;

    let gains = 0;
    let losses = 0;

    for (let index = 1; index <= period; index += 1) {
        const change = values[index] - values[index - 1];

        if (change > 0) gains += change;
        if (change < 0) losses -= change;
    }

    let averageGain = gains / period;
    let averageLoss = losses / period;

    for (let index = period + 1; index < values.length; index += 1) {
        const change = values[index] - values[index - 1];

        averageGain =
            (averageGain * (period - 1) + Math.max(change, 0)) / period;

        averageLoss =
            (averageLoss * (period - 1) + Math.max(-change, 0)) / period;
    }

    if (averageGain === 0 && averageLoss === 0) return 50;
    if (averageLoss === 0) return 100;

    const relativeStrength = averageGain / averageLoss;

    return 100 - 100 / (1 + relativeStrength);
}

function calculateMACD(values) {
    const ema12 = calculateEMA(values, 12);
    const ema26 = calculateEMA(values, 26);

    const macdValues = values.map((_, index) => {
        if (ema12[index] === undefined || ema26[index] === undefined) {
            return null;
        }

        return ema12[index] - ema26[index];
    });

    const validMACD = macdValues.filter(Number.isFinite);
    const signalValues = calculateEMA(validMACD, 9);

    if (validMACD.length === 0 || signalValues.length === 0) {
        return {
            macd: null,
            signal: null,
            histogram: null
        };
    }

    const macd = validMACD.at(-1);
    const signal = signalValues.at(-1);

    return {
        macd,
        signal,
        histogram: macd - signal
    };
}

function round(value, digits = 2) {
    if (!Number.isFinite(value)) return null;

    return Number(value.toFixed(digits));
}

function metricValue(metrics, ...keys) {
    for (const key of keys) {
        const value = metrics[key];

        if (value !== null && value !== undefined && value !== "") {
            const number = Number(value);

            if (Number.isFinite(number)) return number;
        }
    }

    return null;
}

async function getYahooHistoricalCandles(symbol, from, to) {
    const yahooFinance = new YahooFinance({
        suppressNotices: ["yahooSurvey"]
    });

    const result = await yahooFinance.chart(symbol, {
        period1: new Date(from * 1000),
        period2: new Date(to * 1000),
        interval: "1d"
    });

    return (Array.isArray(result?.quotes) ? result.quotes : [])
        .map((quote) => {
            const date = new Date(quote?.date);

            const open = quote?.open;
            const high = quote?.high;
            const low = quote?.low;
            const close = quote?.close;
            const volume = quote?.volume;

            if (
                Number.isNaN(date.getTime()) ||
                ![open, high, low, close, volume].every(Number.isFinite) ||
                open <= 0 ||
                high <= 0 ||
                low <= 0 ||
                close <= 0 ||
                volume < 0
            ) {
                return null;
            }

            return {
                date: date.toISOString().slice(0, 10),
                open,
                high,
                low,
                close,
                volume
            };
        })
        .filter(Boolean)
        .sort((a, b) => a.date.localeCompare(b.date));
}
export function calculateIndicators(candles) {
    const closes = candles.c;

    return {
        rsi14: round(calculateRSI(closes)),
        sma20: round(calculateSMA(closes, 20)),
        sma50: round(calculateSMA(closes, 50)),
        ema20: round(calculateEMA(closes, 20).at(-1)),
        macd: Object.fromEntries(
            Object.entries(calculateMACD(closes)).map(
                ([key, value]) => [key, round(value, 4)]
            )
        )
    };
}

function getWatchlist(userId) {
    return db.prepare(`
        SELECT symbol, created_at AS createdAt
        FROM stock_watchlist
        WHERE user_id = ?
        ORDER BY created_at DESC, symbol ASC
    `).all(userId);
}

router.use(requireAuth);

// GET /api/stocks/search?q=AAPL
router.get("/search", async (req, res, next) => {
    try {
        const query = typeof req.query.q === "string"
            ? req.query.q.trim()
            : "";

        if (!query || query.length > 50) {
            return res.status(400).json({
                error: "Enter a company name or ticker symbol."
            });
        }

        const data = await finnhubRequest("/search", { q: query });

        const results = (Array.isArray(data.result) ? data.result : [])
            .slice(0, 10)
            .map((item) => ({
                symbol: item.symbol,
                description: item.description,
                type: item.type
            }));

        res.json({ results });
    } catch (error) {
        next(error);
    }
});

// GET /api/stocks/watchlist
router.get("/watchlist", (req, res) => {
    res.json({ watchlist: getWatchlist(req.session.userId) });
});

// POST /api/stocks/watchlist { "symbol": "AAPL" }
router.post("/watchlist", (req, res, next) => {
    const symbol = normalizeSymbol(req.body?.symbol);

    if (!symbol) {
        return res.status(400).json({
            error: "Enter a valid ticker symbol."
        });
    }

    try {
        db.prepare(`
            INSERT INTO stock_watchlist (user_id, symbol)
            VALUES (?, ?)
            ON CONFLICT(user_id, symbol) DO NOTHING
        `).run(req.session.userId, symbol);

        res.status(201).json({
            message: `${symbol} is in your watchlist.`,
            watchlist: getWatchlist(req.session.userId)
        });
    } catch (error) {
        next(error);
    }
});

// DELETE /api/stocks/watchlist/AAPL
router.delete("/watchlist/:symbol", (req, res, next) => {
    const symbol = normalizeSymbol(req.params.symbol);

    if (!symbol) {
        return res.status(400).json({
            error: "Invalid ticker symbol."
        });
    }

    try {
        db.prepare(`
            DELETE FROM stock_watchlist
            WHERE user_id = ? AND symbol = ?
        `).run(req.session.userId, symbol);

        res.json({
            message: `${symbol} removed from your watchlist.`,
            watchlist: getWatchlist(req.session.userId)
        });
    } catch (error) {
        next(error);
    }
});

// GET /api/stocks/market-overview
router.get("/market-overview", async (req, res) => {
    if (
        marketOverviewCache &&
        marketOverviewCache.expiresAt > Date.now()
    ) {
        return res.json(marketOverviewCache.data);
    }

    if (!marketOverviewInFlight) {
        marketOverviewInFlight = (async () => {
            const yahooFinance = new YahooFinance();

            const symbols = MARKET_OVERVIEW_INDICES.map(
                (index) => index.symbol
            );

            const quotes = await yahooFinance.quote(symbols);

            const quoteBySymbol = new Map(
                (Array.isArray(quotes) ? quotes : [])
                    .map((quote) => [quote?.symbol, quote])
            );

            const indices = MARKET_OVERVIEW_INDICES.map((index) => {
                const quote = quoteBySymbol.get(index.symbol);

                const validPrice =
                    typeof quote?.regularMarketPrice === "number" &&
                    Number.isFinite(quote.regularMarketPrice) &&
                    quote.regularMarketPrice > 0;

                const rawMarketTime = quote?.regularMarketTime;
                const marketTime = rawMarketTime
                    ? new Date(rawMarketTime)
                    : null;
                const validTimestamp =
                    marketTime instanceof Date &&
                    Number.isFinite(marketTime.getTime());

                return {
                    symbol: index.symbol,
                    name: index.name,
                    region: index.region,
                    available: Boolean(validPrice),
                    price: validPrice
                        ? quote.regularMarketPrice
                        : null,
                    change: Number.isFinite(quote?.regularMarketChange)
                        ? quote.regularMarketChange
                        : null,
                    changePercent: Number.isFinite(
                        quote?.regularMarketChangePercent
                    )
                        ? quote.regularMarketChangePercent
                        : null,
                    currency: quote?.currency || null,
                    marketState: quote?.marketState || null,
                    marketTime: validTimestamp
                        ? marketTime.toISOString()
                        : null,
                    quoteSource: quote?.quoteSourceName || "Yahoo Finance",
                    delayedByMinutes: Number.isFinite(
                        quote?.exchangeDataDelayedBy
                    )
                        ? quote.exchangeDataDelayedBy
                        : null
                };
            });

            const data = {
                source: "Yahoo Finance",
                generatedAt: new Date().toISOString(),
                cacheDurationSeconds:
                    MARKET_OVERVIEW_CACHE_TTL_MS / 1000,
                indices
            };

            marketOverviewCache = {
                data,
                expiresAt: Date.now() + MARKET_OVERVIEW_CACHE_TTL_MS
            };

            return data;
        })().finally(() => {
            marketOverviewInFlight = null;
        });
    }

    try {
        const data = await marketOverviewInFlight;
        return res.json(data);
    } catch {
        return res.status(502).json({
            error: "Market overview data is temporarily unavailable. Please try again."
        });
    }
});
// GET /api/stocks/market-breadth
// Breadth is measured only across Yahoo Finance's US most-active universe.
router.get("/market-breadth", async (req, res) => {
    if (
        marketBreadthCache &&
        marketBreadthCache.expiresAt > Date.now()
    ) {
        return res.json(marketBreadthCache.data);
    }

    if (!marketBreadthInFlight) {
        marketBreadthInFlight = (async () => {
            const yahooFinance = new YahooFinance({
                suppressNotices: ["yahooSurvey"]
            });

            const quotesBySymbol = new Map();
            let reportedTotal = null;

            for (
                let start = 0;
                reportedTotal === null || start < reportedTotal;
                start += MARKET_BREADTH_PAGE_SIZE
            ) {
                const result = await yahooFinance.screener(
                    "most_actives",
                    {
                        count: MARKET_BREADTH_PAGE_SIZE,
                        start,
                        region: "US",
                        lang: "en-US"
                    }
                );

                const pageTotal = result?.total;
                const pageQuotes = result?.quotes;

                if (
                    !Number.isInteger(pageTotal) ||
                    pageTotal < 0 ||
                    pageTotal > MARKET_BREADTH_MAX_SYMBOLS ||
                    !Array.isArray(pageQuotes)
                ) {
                    throw new Error(
                        "Yahoo Finance returned an invalid screener response."
                    );
                }

                if (reportedTotal === null) {
                    reportedTotal = pageTotal;
                } else if (pageTotal !== reportedTotal) {
                    throw new Error(
                        "The Yahoo Finance screener changed during pagination."
                    );
                }

                if (pageQuotes.length === 0 && start < reportedTotal) {
                    throw new Error(
                        "Yahoo Finance returned an incomplete screener page."
                    );
                }

                for (const quote of pageQuotes) {
                    const symbol = typeof quote?.symbol === "string"
                        ? quote.symbol.trim()
                        : "";

                    if (symbol) {
                        quotesBySymbol.set(symbol, quote);
                    }
                }

                if (pageQuotes.length < MARKET_BREADTH_PAGE_SIZE) {
                    if (start + pageQuotes.length < reportedTotal) {
                        throw new Error(
                            "Yahoo Finance returned fewer rows than expected."
                        );
                    }
                }
            }

            if (quotesBySymbol.size !== reportedTotal) {
                throw new Error(
                    "Yahoo Finance returned an incomplete or duplicated universe."
                );
            }

            const breadthStats = calculateMarketBreadth(
                [...quotesBySymbol.values()],
                reportedTotal
            );

            const data = {
                source: "Yahoo Finance",
                universe: "US most-active stocks",
                region: "United States",
                generatedAt: new Date().toISOString(),
                cacheDurationSeconds:
                    MARKET_BREADTH_CACHE_TTL_MS / 1000,
                reportedTotal,
                returnedCount: quotesBySymbol.size,
                ...breadthStats
            };

            marketBreadthCache = {
                data,
                expiresAt: Date.now() + MARKET_BREADTH_CACHE_TTL_MS
            };

            return data;
        })().finally(() => {
            marketBreadthInFlight = null;
        });
    }

    try {
        const data = await marketBreadthInFlight;
        return res.json(data);
    } catch {
        return res.status(502).json({
            error: "Market breadth data is temporarily unavailable. Please try again."
        });
    }
});
// GET /api/stocks/market-movers
// Uses Yahoo Finance predefined US day-gainer and day-loser screens.
router.get("/market-movers", async (req, res) => {
    if (
        marketMoversCache &&
        marketMoversCache.expiresAt > Date.now()
    ) {
        return res.json(marketMoversCache.data);
    }

    if (!marketMoversInFlight) {
        marketMoversInFlight = (async () => {
            const yahooFinance = new YahooFinance({
                suppressNotices: ["yahooSurvey"]
            });

            const movers = await fetchUsMarketMovers(yahooFinance);

            const data = {
                ...movers,
                cacheDurationSeconds:
                    MARKET_MOVERS_CACHE_TTL_MS / 1000
            };

            marketMoversCache = {
                data,
                expiresAt: Date.now() + MARKET_MOVERS_CACHE_TTL_MS
            };

            return data;
        })().finally(() => {
            marketMoversInFlight = null;
        });
    }

    try {
        const data = await marketMoversInFlight;
        return res.json(data);
    } catch (error) {
        console.error(
            "[stocks] Market Movers data request failed:",
            error.message
        );

        return res.status(502).json({
            error: "Market Movers data is temporarily unavailable. Please try again."
        });
    }
});
// GET /api/stocks/quote/AAPL
router.get("/quote/:symbol", async (req, res) => {
    const symbol = normalizeSymbol(req.params.symbol);

    if (!symbol) {
        return res.status(400).json({
            error: "Invalid ticker symbol."
        });
    }

    try {
        const liveQuote = await getFinnhubQuote(symbol);

        return res.json({
            symbol: liveQuote.symbol,
            quote: {
                current: liveQuote.price,
                change: liveQuote.change,
                changePercent: liveQuote.changePercent,
                open: liveQuote.open,
                previousClose: liveQuote.previousClose,
                high: liveQuote.high,
                low: liveQuote.low,
                timestamp: liveQuote.timestamp
            },
            quoteSource: "Finnhub"
        });
    } catch (error) {
        console.error(
            `[stocks] Live quote failed for ${symbol}:`,
            error.message
        );

        return res.status(error.status || 502).json({
            error: "Live quote data is temporarily unavailable. Please try again."
        });
    }
});
// GET /api/stocks/AAPL
// GET /api/stocks/intraday/AAPL?interval=5m
router.get("/intraday/:symbol", async (req, res) => {
    const symbol = normalizeSymbol(req.params.symbol);
    const interval = typeof req.query.interval === "string"
        ? req.query.interval.trim().toLowerCase()
        : "5m";

    const intervalSettings = {
        "1m": {
            yahooInterval: "1m",
            lookbackSeconds: 7 * 24 * 60 * 60
        },
        "5m": {
            yahooInterval: "5m",
            lookbackSeconds: 60 * 24 * 60 * 60
        },
        "15m": {
            yahooInterval: "15m",
            lookbackSeconds: 60 * 24 * 60 * 60
        },
        "1h": {
            yahooInterval: "60m",
            lookbackSeconds: 60 * 24 * 60 * 60
        }
    };

    if (!symbol) {
        return res.status(400).json({
            error: "Invalid ticker symbol."
        });
    }

    const settings = intervalSettings[interval];

    if (!settings) {
        return res.status(400).json({
            error: "Unsupported interval. Use 1m, 5m, 15m or 1h."
        });
    }

    const cacheKey = `${symbol}:${interval}`;
    const cached = intradayCache.get(cacheKey);

    if (cached && cached.expiresAt > Date.now()) {
        return res.json({
            ...cached.data,
            cached: true
        });
    }

    const to = Math.floor(Date.now() / 1000);
    const from = to - settings.lookbackSeconds;

    let timeoutId;

    try {
        const yahooFinance = new YahooFinance({
            suppressNotices: ["yahooSurvey"]
        });

        const result = await Promise.race([
            yahooFinance.chart(symbol, {
                period1: new Date(from * 1000),
                period2: new Date(to * 1000),
                interval: settings.yahooInterval
            }),
            new Promise((_, reject) => {
                timeoutId = setTimeout(
                    () => reject(new Error("Intraday data request timed out.")),
                    10000
                );
            })
        ]);

        const quotes = Array.isArray(result?.quotes)
            ? result.quotes
            : [];

        const history = quotes
            .map((quote) => {
                const date = new Date(quote?.date);
                const open = quote?.open;
                const high = quote?.high;
                const low = quote?.low;
                const close = quote?.close;
                const volume = quote?.volume;

                if (
                    Number.isNaN(date.getTime()) ||
                    ![open, high, low, close, volume].every(Number.isFinite) ||
                    open <= 0 ||
                    high <= 0 ||
                    low <= 0 ||
                    close <= 0 ||
                    volume < 0 ||
                    high < low ||
                    high < Math.max(open, close) ||
                    low > Math.min(open, close)
                ) {
                    return null;
                }

                return {
                    time: Math.floor(date.getTime() / 1000),
                    date: date.toISOString(),
                    open,
                    high,
                    low,
                    close,
                    volume
                };
            })
            .filter(Boolean)
            .sort((a, b) => a.time - b.time);

        if (history.length === 0) {
            return res.status(502).json({
                error: `Yahoo Finance returned no usable ${interval} candles for ${symbol}.`
            });
        }

        const data = {
            symbol,
            interval,
            history,
            dataStatus: {
                source: "Yahoo Finance intraday candles",
                interval,
                historyAvailable: true,
                candleCount: history.length,
                firstCandle: history[0].date,
                latestCandle: history[history.length - 1].date,
                note: "Intraday data is supplied by Yahoo Finance and may be delayed."
            }
        };

        if (intradayCache.size >= INTRADAY_MAX_CACHE_ENTRIES) {
            const oldestKey = intradayCache.keys().next().value;
            if (oldestKey !== undefined) {
                intradayCache.delete(oldestKey);
            }
        }

        intradayCache.set(cacheKey, {
            data,
            expiresAt: Date.now() + INTRADAY_CACHE_TTL_MS
        });

        return res.json({
            ...data,
            cached: false
        });
    } catch (error) {
        console.error(
            `[stocks] Intraday data failed for ${symbol} (${interval}):`,
            error.message
        );

        return res.status(502).json({
            error: "Intraday market data is temporarily unavailable. Please try again."
        });
    } finally {
        clearTimeout(timeoutId);
    }
});
async function fetchDailyTechnicalData(symbol) {
    const cached = dailyCache.get(symbol);

    if (cached && cached.expiresAt > Date.now()) {
        return {
            ...cached.data,
            cached: true
        };
    }

    const to = Math.floor(Date.now() / 1000);
    const from = to - 400 * 24 * 60 * 60;

    let history = [];
    let historySource = null;
    let timeoutId;

    try {
        // Prefer Finnhub, matching the existing daily history endpoint.
        try {
            const candles = await finnhubRequest("/stock/candle", {
                symbol,
                resolution: "D",
                from,
                to
            });

            const validCandles =
                candles?.s === "ok" &&
                Array.isArray(candles.t) &&
                Array.isArray(candles.o) &&
                Array.isArray(candles.h) &&
                Array.isArray(candles.l) &&
                Array.isArray(candles.c) &&
                Array.isArray(candles.v) &&
                candles.t.length > 0 &&
                candles.t.length === candles.o.length &&
                candles.t.length === candles.h.length &&
                candles.t.length === candles.l.length &&
                candles.t.length === candles.c.length &&
                candles.t.length === candles.v.length;

            if (validCandles) {
                history = candles.t.map((timestamp, index) => ({
                    date: new Date(timestamp * 1000).toISOString().slice(0, 10),
                    open: candles.o[index],
                    high: candles.h[index],
                    low: candles.l[index],
                    close: candles.c[index],
                    volume: candles.v[index]
                })).filter((candle) => {
                    const values = [
                        candle.open,
                        candle.high,
                        candle.low,
                        candle.close,
                        candle.volume
                    ];

                    return (
                        Number.isFinite(new Date(candle.date).getTime()) &&
                        values.every(Number.isFinite) &&
                        candle.open > 0 &&
                        candle.high > 0 &&
                        candle.low > 0 &&
                        candle.close > 0 &&
                        candle.volume >= 0 &&
                        candle.high >= candle.low &&
                        candle.high >= Math.max(candle.open, candle.close) &&
                        candle.low <= Math.min(candle.open, candle.close)
                    );
                });

                if (history.length > 0) {
                    historySource = "Finnhub daily candles";
                }
            }
        } catch (error) {
            console.warn(
                `[stocks] Finnhub daily candles unavailable for ${symbol}; trying Yahoo Finance:`,
                error.message
            );
        }

        // Use Yahoo Finance if Finnhub did not provide usable candles.
        if (history.length === 0) {
            const yahooHistory = await Promise.race([
                getYahooHistoricalCandles(symbol, from, to),
                new Promise((_, reject) => {
                    timeoutId = setTimeout(
                        () => reject(new Error("Yahoo Finance daily request timed out.")),
                        10000
                    );
                })
            ]);

            if (yahooHistory.length > 0) {
                history = yahooHistory;
                historySource = "Yahoo Finance daily candles";
            }
        }

        if (history.length === 0) {
            throw new Error(`Daily historical candles are unavailable for ${symbol}.`);
        }

        const data = {
            symbol,
            history,
            dataStatus: {
                source: historySource,
                historyAvailable: true,
                candleCount: history.length,
                firstCandle: history[0].date,
                latestCandle: history[history.length - 1].date,
                note: "Daily historical candles may be delayed."
            }
        };

        if (dailyCache.size >= DAILY_MAX_CACHE_ENTRIES) {
            const oldestKey = dailyCache.keys().next().value;

            if (oldestKey !== undefined) {
                dailyCache.delete(oldestKey);
            }
        }

        dailyCache.set(symbol, {
            data,
            expiresAt: Date.now() + DAILY_CACHE_TTL_MS
        });

        return {
            ...data,
            cached: false
        };
    } finally {
        if (timeoutId) {
            clearTimeout(timeoutId);
        }
    }
}

export async function getDailyTechnicalData(value) {
    const symbol = normalizeSymbol(value);

    if (!symbol) {
        const error = new Error("Invalid ticker symbol.");
        error.status = 400;
        throw error;
    }

    return fetchDailyTechnicalData(symbol);
}

router.get("/daily/:symbol", async (req, res) => {
    try {
        const data = await getDailyTechnicalData(req.params.symbol);
        return res.json(data);
    } catch (error) {
        if (error.status === 400) {
            return res.status(400).json({
                error: "Invalid ticker symbol."
            });
        }

        console.error(
            `[stocks] Daily candles failed for ${String(req.params.symbol).toUpperCase()}:`,
            error.message
        );

        return res.status(502).json({
            error: "Daily historical data is temporarily unavailable. Please try again."
        });
    }
});

router.get("/:symbol", async (req, res, next) => {
    const symbol = normalizeSymbol(req.params.symbol);

    if (!symbol) {
        return res.status(400).json({
            error: "Invalid ticker symbol."
        });
    }

    try {
        const to = Math.floor(Date.now() / 1000);
        const from = to - 400 * 24 * 60 * 60;

        // Quotes, company profiles and financial metrics are required.
        // Historical candles are optional because Finnhub access can vary
        // by account plan. A candle failure must not block fundamentals.
        let candleUnavailableReason = null;

        const candleRequest = finnhubRequest("/stock/candle", {
            symbol,
            resolution: "D",
            from,
            to
        }).catch((error) => {
            if (error.status === 502 && /HTTP 403|denied access/.test(error.message)) {
                candleUnavailableReason =
                    "Historical candles are restricted by your Finnhub API access or plan.";
            } else if (error.status === 429) {
                candleUnavailableReason =
                    "Historical candles are temporarily unavailable because the Finnhub rate limit was reached.";
            } else if (error.name === "TimeoutError" ||
                       error.name === "AbortError") {
                candleUnavailableReason =
                    "The historical price request timed out.";
            } else {
                candleUnavailableReason =
                    "Historical price data could not be loaded from Finnhub.";
            }

            return null;
        });

        const [quote, profile, metrics, candles, cashFlow, balanceSheet] = await Promise.all([
            finnhubRequest("/quote", { symbol }),
            finnhubRequest("/stock/profile2", { symbol }),
            finnhubRequest("/stock/metric", {
                symbol,
                metric: "all"
            }),
            candleRequest,
            Promise.race([
                getOptionalCashFlow(symbol),
                new Promise((resolve) => setTimeout(() => resolve({
                    available: false,
                    source: "Yahoo Finance",
                    currency: null,
                    periods: [],
                    message: "Cash-flow lookup timed out."
                }), 8000))
            ]),
            Promise.race([
                getOptionalBalanceSheet(symbol),
                new Promise((resolve) => setTimeout(() => resolve({
                    available: false,
                    source: "Yahoo Finance",
                    date: null,
                    totalDebt: null,
                    netDebt: null,
                    sharesOutstanding: null
                }), 8000))
            ])
        ]);

        const validCandles =
            candles?.s === "ok" &&
            Array.isArray(candles.c) &&
            Array.isArray(candles.t) &&
            Array.isArray(candles.o) &&
            Array.isArray(candles.h) &&
            Array.isArray(candles.l) &&
            Array.isArray(candles.v) &&
            candles.c.length > 0;

        let history = validCandles
            ? candles.t.map((timestamp, index) => ({
                date: new Date(timestamp * 1000).toISOString().slice(0, 10),
                open: candles.o[index],
                high: candles.h[index],
                low: candles.l[index],
                close: candles.c[index],
                volume: candles.v[index]
            }))
            : [];

        let historySource = validCandles
            ? "Finnhub daily candles"
            : "Unavailable";

        let historyError = validCandles
            ? null
            : candleUnavailableReason ||
              "Finnhub returned no historical candle data for this symbol.";

        if (!validCandles) {
            let timeoutId;

            try {
                const yahooHistory = await Promise.race([
                    getYahooHistoricalCandles(symbol, from, to),
                    new Promise((_, reject) => {
                        timeoutId = setTimeout(
                            () => reject(new Error("Yahoo Finance request timed out.")),
                            10000
                        );
                    })
                ]);

                if (yahooHistory.length > 0) {
                    history = yahooHistory;
                    historySource = "Yahoo Finance daily candles";
                    historyError = null;
                } else {
                    historyError =
                        "Neither Finnhub nor Yahoo Finance returned usable historical candles.";
                }
            } catch {
                historyError =
                    "Historical candles are unavailable from both Finnhub and Yahoo Finance.";
            } finally {
                clearTimeout(timeoutId);
            }
        }

        const metricData = metrics?.metric ?? {};

        res.json({
            symbol,

            quote: {
                current: Number.isFinite(quote?.c) && quote.c > 0
                    ? quote.c
                    : null,
                change: Number.isFinite(quote?.d) ? quote.d : null,
                changePercent: Number.isFinite(quote?.dp) ? quote.dp : null,
                high: Number.isFinite(quote?.h) ? quote.h : null,
                low: Number.isFinite(quote?.l) ? quote.l : null,
                open: Number.isFinite(quote?.o) ? quote.o : null,
                previousClose: Number.isFinite(quote?.pc) ? quote.pc : null,
                timestamp: Number.isFinite(quote?.t)
                    ? new Date(quote.t * 1000).toISOString()
                    : null
            },

            company: {
                name: profile?.name || symbol,
                ticker: profile?.ticker || symbol,
                exchange: profile?.exchange || null,
                industry: profile?.finnhubIndustry || null,
                country: profile?.country || null,
                currency: profile?.currency || null,
                website: profile?.weburl || null,
                marketCapitalization:
                    Number.isFinite(profile?.marketCapitalization)
                        ? profile.marketCapitalization
                        : null
            },

            cashFlow,
            balanceSheet,

            fundamentals: {
                peTTM: metricValue(metricData, "peTTM"),
                epsTTM: metricValue(metricData, "epsTTM"),
                revenuePerShareTTM:
                    metricValue(metricData, "revenuePerShareTTM"),

                netProfitMarginTTM:
                    metricValue(metricData, "netProfitMarginTTM"),
                grossMarginTTM:
                    metricValue(metricData, "grossMarginTTM"),
                operatingMarginTTM:
                    metricValue(metricData, "operatingMarginTTM"),

                roeTTM: metricValue(metricData, "roeTTM"),
                roaTTM: metricValue(metricData, "roaTTM"),
                currentRatio:
                    metricValue(metricData, "currentRatioQuarterly"),

                priceToBook:
                    metricValue(metricData, "pbQuarterly", "pbAnnual"),
                beta: metricValue(metricData, "beta"),
                debtToEquity:
                    metricValue(
                        metricData,
                        "totalDebt/totalEquityQuarterly",
                        "totalDebt/totalEquityAnnual",
                        "totalDebtToEquityQuarterly",
                        "totalDebtToEquityAnnual"
                    ),

                revenueGrowthTTMYoy:
                    metricValue(metricData, "revenueGrowthTTMYoy"),
                epsGrowthTTMYoy:
                    metricValue(metricData, "epsGrowthTTMYoy"),

                dividendYieldIndicatedAnnual:
                    metricValue(metricData, "dividendYieldIndicatedAnnual"),

                week52High: metricValue(metricData, "52WeekHigh"),
                week52Low: metricValue(metricData, "52WeekLow")
            },

            history,

            indicators: history.length > 0
                ? calculateIndicators({
                    c: history.map((item) => item.close)
                })
                : {
                    rsi14: null,
                    sma20: null,
                    sma50: null,
                    ema20: null,
                    macd: {
                        macd: null,
                        signal: null,
                        histogram: null
                    }
                },

            dataStatus: {
                quoteSource: "Finnhub",
                historySource,
                historyAvailable: history.length > 0,
                historyError,
                quoteTimestamp: Number.isFinite(quote?.t)
                    ? new Date(quote.t * 1000).toISOString()
                    : null,
                note: history.length > 0
                    ? historySource === "Yahoo Finance daily candles"
                        ? "Historical candles supplied by Yahoo Finance; quote and fundamental data supplied by Finnhub."
                        : "Market data may be delayed or limited by your Finnhub plan."
                    : "Quote and fundamental data may be available even when historical candles are unavailable."
            }
        });
    } catch (error) {
        next(error);
    }
});

export default router;
