import db from "./db.js";
import {
    getDailyTechnicalData,
    calculateIndicators
} from "./stocks.js";
import {
    calculateTradingSignal
} from "../public/trading-signal-engine.js";

const INITIAL_DELAY_MS = 10_000;
const CYCLE_INTERVAL_MS = 5 * 60 * 1000;
const REQUEST_INTERVAL_MS = 1100;
const MINIMUM_CANDLES = 50;

let timer = null;
let running = false;
let stopped = true;

// Store the latest signal separately for every user and ticker.
db.exec(`
    CREATE TABLE IF NOT EXISTS trading_signal_states (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        symbol TEXT NOT NULL,
        signal TEXT NOT NULL
            CHECK (signal IN ('BUY BIAS', 'SELL BIAS', 'HOLD')),
        score INTEGER NOT NULL,
        price REAL NOT NULL CHECK (price > 0),
        indicators_json TEXT NOT NULL,
        reasons_json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(user_id, symbol),
        FOREIGN KEY (user_id)
            REFERENCES users(id)
            ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS
        idx_trading_signal_states_user_updated
    ON trading_signal_states(user_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS trading_signal_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        symbol TEXT NOT NULL,
        previous_signal TEXT
            CHECK (
                previous_signal IS NULL OR
                previous_signal IN ('BUY BIAS', 'SELL BIAS', 'HOLD')
            ),
        signal TEXT NOT NULL
            CHECK (signal IN ('BUY BIAS', 'SELL BIAS')),
        score INTEGER NOT NULL,
        price REAL NOT NULL CHECK (price > 0),
        created_at TEXT NOT NULL,
        FOREIGN KEY (user_id)
            REFERENCES users(id)
            ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS
        idx_trading_signal_events_user_id
    ON trading_signal_events(user_id, id);
`);

function isValidSignalResult(result) {
    return Boolean(
        result &&
        ["BUY BIAS", "SELL BIAS", "HOLD"].includes(result.signal) &&
        Number.isFinite(result.score) &&
        Number.isFinite(result.price) &&
        result.price > 0 &&
        result.indicators &&
        [
            result.indicators.rsi,
            result.indicators.sma20,
            result.indicators.sma50,
            result.indicators.ema20,
            result.indicators.macd,
            result.indicators.signal,
            result.indicators.histogram
        ].every(Number.isFinite) &&
        Array.isArray(result.reasons)
    );
}

// Update one user's signal and record only genuine BUY/SELL transitions.
export function recordTradingSignalForUser(
    userId,
    symbol,
    result,
    timestamp = new Date().toISOString()
) {
    if (
        !Number.isSafeInteger(userId) ||
        userId <= 0 ||
        typeof symbol !== "string" ||
        !/^[A-Z0-9.^_-]{1,20}$/.test(symbol) ||
        !isValidSignalResult(result) ||
        typeof timestamp !== "string" ||
        Number.isNaN(Date.parse(timestamp))
    ) {
        throw new Error("Invalid trading signal data supplied.");
    }

    const transaction = db.transaction(() => {
        const previous = db.prepare(`
            SELECT signal
            FROM trading_signal_states
            WHERE user_id = ? AND symbol = ?
        `).get(userId, symbol);

        const previousSignal = previous?.signal ?? null;

        const updateState = db.prepare(`
            INSERT INTO trading_signal_states (
                user_id,
                symbol,
                signal,
                score,
                price,
                indicators_json,
                reasons_json,
                updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(user_id, symbol) DO UPDATE SET
                signal = excluded.signal,
                score = excluded.score,
                price = excluded.price,
                indicators_json = excluded.indicators_json,
                reasons_json = excluded.reasons_json,
                updated_at = excluded.updated_at
        `);

        updateState.run(
            userId,
            symbol,
            result.signal,
            result.score,
            result.price,
            JSON.stringify(result.indicators),
            JSON.stringify(result.reasons),
            timestamp
        );

        let eventId = null;

        const isNotificationSignal =
            result.signal === "BUY BIAS" ||
            result.signal === "SELL BIAS";

        if (
            isNotificationSignal &&
            previousSignal !== result.signal
        ) {
            const event = db.prepare(`
                INSERT INTO trading_signal_events (
                    user_id,
                    symbol,
                    previous_signal,
                    signal,
                    score,
                    price,
                    created_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?)
            `).run(
                userId,
                symbol,
                previousSignal,
                result.signal,
                result.score,
                result.price,
                timestamp
            );

            eventId = Number(event.lastInsertRowid);
        }

        return {
            userId,
            symbol,
            previousSignal,
            signal: result.signal,
            eventCreated: eventId !== null,
            eventId
        };
    });

    return transaction();
}

function getWatchlistSymbols() {
    return db.prepare(`
        SELECT DISTINCT symbol
        FROM stock_watchlist
        ORDER BY symbol ASC
    `).all().map((row) => row.symbol);
}

function getUsersWatchingSymbol(symbol) {
    return db.prepare(`
        SELECT user_id
        FROM stock_watchlist
        WHERE symbol = ?
        ORDER BY user_id ASC
    `).all(symbol).map((row) => row.user_id);
}

function buildSignalResult(data) {
    if (!Array.isArray(data?.history)) {
        throw new Error("Daily candle history is unavailable.");
    }

    const history = data.history;

    if (history.length < MINIMUM_CANDLES) {
        throw new Error(
            `Insufficient daily history: ${history.length} candles; ` +
            `${MINIMUM_CANDLES} required.`
        );
    }

    const closes = history.map((candle) => candle?.close);

    if (
        closes.some((close) =>
            typeof close !== "number" ||
            !Number.isFinite(close) ||
            close <= 0
        )
    ) {
        throw new Error("Daily candle history contains invalid closing prices.");
    }

    const price = closes.at(-1);

    const indicators = calculateIndicators({
        c: closes
    });

    const result = calculateTradingSignal({
        quote: {
            current: price
        },
        history,
        indicators
    });

    if (!isValidSignalResult(result)) {
        throw new Error(
            "The signal calculation returned incomplete or invalid data."
        );
    }

    return result;
}

// One market-data request per unique symbol, shared across subscribers.
export async function runTradingSignalCycle({
    fetchData = getDailyTechnicalData,
    shouldStop = () => false,
    wait = (milliseconds) =>
        new Promise((resolve) => setTimeout(resolve, milliseconds))
} = {}) {
    const symbols = getWatchlistSymbols();

    const summary = {
        symbolsChecked: 0,
        usersEvaluated: 0,
        eventsCreated: 0,
        errors: 0
    };

    for (let index = 0; index < symbols.length; index += 1) {
        if (shouldStop()) {
            break;
        }

        if (index > 0) {
            await wait(REQUEST_INTERVAL_MS);
        }

        if (shouldStop()) {
            break;
        }

        const symbol = symbols[index];
        const userIds = getUsersWatchingSymbol(symbol);

        if (userIds.length === 0) {
            continue;
        }

        try {
            const data = await fetchData(symbol);

            if (shouldStop()) {
                break;
            }

            const result = buildSignalResult(data);

            summary.symbolsChecked += 1;

            for (const userId of userIds) {
                if (shouldStop()) {
                    break;
                }

                const recorded = recordTradingSignalForUser(
                    userId,
                    symbol,
                    result
                );

                summary.usersEvaluated += 1;

                if (recorded.eventCreated) {
                    summary.eventsCreated += 1;

                    console.info(
                        `[trading-signal-monitor] ${symbol} ` +
                        `${recorded.signal} for user ${userId}.`
                    );
                }
            }
        } catch (error) {
            summary.errors += 1;

            console.warn(
                `[trading-signal-monitor] ${symbol}: ${error.message}`
            );
        }
    }

    return summary;
}

async function runAndScheduleNextCycle() {
    if (stopped || running) {
        return;
    }

    running = true;
    const startedAt = Date.now();

    try {
        const summary = await runTradingSignalCycle({
            shouldStop: () => stopped
        });

        console.info(
            "[trading-signal-monitor] Cycle completed:",
            summary
        );
    } catch (error) {
        console.error(
            `[trading-signal-monitor] Cycle failed: ${error.message}`
        );
    } finally {
        running = false;

        if (!stopped) {
            const elapsed = Date.now() - startedAt;
            const delay = Math.max(0, CYCLE_INTERVAL_MS - elapsed);

            timer = setTimeout(runAndScheduleNextCycle, delay);
            timer.unref?.();
        }
    }
}

export function startTradingSignalMonitor() {
    if (
        process.env.NODE_ENV === "test" ||
        !stopped ||
        running
    ) {
        return false;
    }

    stopped = false;

    timer = setTimeout(runAndScheduleNextCycle, INITIAL_DELAY_MS);
    timer.unref?.();

    console.log(
        "[trading-signal-monitor] Background monitoring scheduled."
    );

    return true;
}

export function stopTradingSignalMonitor() {
    stopped = true;

    if (timer) {
        clearTimeout(timer);
        timer = null;
    }
}
