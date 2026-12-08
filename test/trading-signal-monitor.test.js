import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const temporaryDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), "taskspace-trading-signal-tests-")
);

process.env.TASKSPACE_DB_PATH = path.join(
    temporaryDirectory,
    "signals-test.db"
);

process.env.NODE_ENV = "test";

const { default: db } = await import("../src/db.js");

const {
    recordTradingSignalForUser,
    runTradingSignalCycle
} = await import("../src/trading-signal-monitor.js");

function createUser(username) {
    return Number(
        db.prepare(`
            INSERT INTO users (username, password_hash)
            VALUES (?, ?)
        `).run(username, "test-password-hash").lastInsertRowid
    );
}

function addToWatchlist(userId, symbol) {
    db.prepare(`
        INSERT INTO stock_watchlist (user_id, symbol)
        VALUES (?, ?)
    `).run(userId, symbol);
}

function makeResult(signal, score, price = 150) {
    return {
        signal,
        score,
        price,
        indicators: {
            rsi: 60,
            sma20: 140,
            sma50: 130,
            ema20: 139,
            macd: 2,
            signal: 1,
            histogram: 1
        },
        reasons: ["Test signal"]
    };
}

function makeHistory(count, direction = 1) {
    const closes = Array.from(
        { length: count },
        (_, index) => 100 + direction * index * 0.5
    );

    return closes.map((close, index) => ({
        date: new Date(Date.UTC(2026, 0, 1 + index))
            .toISOString()
            .slice(0, 10),
        open: close,
        high: close + 1,
        low: close - 1,
        close,
        volume: 1000
    }));
}

function getState(userId, symbol) {
    return db.prepare(`
        SELECT *
        FROM trading_signal_states
        WHERE user_id = ? AND symbol = ?
    `).get(userId, symbol);
}

function getEvents(userId, symbol) {
    return db.prepare(`
        SELECT *
        FROM trading_signal_events
        WHERE user_id = ? AND symbol = ?
        ORDER BY id ASC
    `).all(userId, symbol);
}

const user1 = createUser("signal_monitor_user_1");
const user2 = createUser("signal_monitor_user_2");

after(() => {
    db.close();

    fs.rmSync(temporaryDirectory, {
        recursive: true,
        force: true
    });
});

test("Trading signal monitor", async (t) => {
    await t.test("Initial BUY creates one notification event", () => {
        const result = recordTradingSignalForUser(
            user1,
            "DIRECT",
            makeResult("BUY BIAS", 60),
            "2026-12-08T10:00:00.000Z"
        );

        assert.equal(result.previousSignal, null);
        assert.equal(result.signal, "BUY BIAS");
        assert.equal(result.eventCreated, true);
        assert.ok(result.eventId);

        const events = getEvents(user1, "DIRECT");

        assert.equal(events.length, 1);
        assert.equal(events[0].previous_signal, null);
        assert.equal(events[0].signal, "BUY BIAS");
    });

    await t.test("An unchanged BUY signal does not create another event", () => {
        const result = recordTradingSignalForUser(
            user1,
            "DIRECT",
            makeResult("BUY BIAS", 65),
            "2026-12-08T10:01:00.000Z"
        );

        assert.equal(result.previousSignal, "BUY BIAS");
        assert.equal(result.eventCreated, false);
        assert.equal(getEvents(user1, "DIRECT").length, 1);

        assert.equal(getState(user1, "DIRECT").score, 65);
    });

    await t.test("BUY to HOLD updates state without notification", () => {
        const result = recordTradingSignalForUser(
            user1,
            "DIRECT",
            makeResult("HOLD", 10),
            "2026-12-08T10:02:00.000Z"
        );

        assert.equal(result.previousSignal, "BUY BIAS");
        assert.equal(result.eventCreated, false);
        assert.equal(getState(user1, "DIRECT").signal, "HOLD");
        assert.equal(getEvents(user1, "DIRECT").length, 1);
    });

    await t.test("HOLD to SELL creates a new notification event", () => {
        const result = recordTradingSignalForUser(
            user1,
            "DIRECT",
            makeResult("SELL BIAS", -60),
            "2026-12-08T10:03:00.000Z"
        );

        assert.equal(result.previousSignal, "HOLD");
        assert.equal(result.eventCreated, true);

        const events = getEvents(user1, "DIRECT");

        assert.equal(events.length, 2);
        assert.equal(events[1].previous_signal, "HOLD");
        assert.equal(events[1].signal, "SELL BIAS");
    });

    await t.test("Each user's signal state and events are isolated", () => {
        const result = recordTradingSignalForUser(
            user2,
            "DIRECT",
            makeResult("SELL BIAS", -55),
            "2026-12-08T10:04:00.000Z"
        );

        assert.equal(result.previousSignal, null);
        assert.equal(result.eventCreated, true);

        assert.equal(getState(user1, "DIRECT").signal, "SELL BIAS");
        assert.equal(getState(user2, "DIRECT").signal, "SELL BIAS");

        assert.equal(getEvents(user1, "DIRECT").length, 2);
        assert.equal(getEvents(user2, "DIRECT").length, 1);
    });

    await t.test("Invalid signal results are rejected", () => {
        assert.throws(
            () => recordTradingSignalForUser(
                user1,
                "INVALID",
                {
                    signal: "BUY BIAS",
                    score: 50,
                    price: 100,
                    indicators: {},
                    reasons: []
                }
            ),
            /Invalid trading signal data/
        );

        assert.throws(
            () => recordTradingSignalForUser(
                user1,
                "INVALID",
                makeResult("BUY BIAS", 50, 0)
            ),
            /Invalid trading signal data/
        );

        assert.throws(
            () => recordTradingSignalForUser(
                user1,
                "INVALID",
                makeResult("UNKNOWN", 50)
            ),
            /Invalid trading signal data/
        );

        assert.equal(getState(user1, "INVALID"), undefined);
    });

    await t.test("One ticker fetch is shared across its users", async () => {
        addToWatchlist(user1, "CYCLE");
        addToWatchlist(user2, "CYCLE");
        addToWatchlist(user1, "UNAVAILABLE");

        const history = makeHistory(200);
        const fetchedSymbols = [];

        const summary = await runTradingSignalCycle({
            fetchData: async (symbol) => {
                fetchedSymbols.push(symbol);

                if (symbol === "UNAVAILABLE") {
                    throw new Error("Simulated provider failure.");
                }

                return {
                    symbol,
                    history
                };
            },
            wait: async () => {}
        });

        assert.equal(
            fetchedSymbols.filter((symbol) => symbol === "CYCLE").length,
            1
        );

        assert.equal(
            fetchedSymbols.filter(
                (symbol) => symbol === "UNAVAILABLE"
            ).length,
            1
        );

        assert.deepEqual(summary, {
            symbolsChecked: 1,
            usersEvaluated: 2,
            eventsCreated: 2,
            errors: 1
        });

        assert.ok(getState(user1, "CYCLE"));
        assert.ok(getState(user2, "CYCLE"));

        assert.equal(getState(user1, "CYCLE").signal, "BUY BIAS");
        assert.equal(getState(user2, "CYCLE").signal, "BUY BIAS");

        assert.equal(getState(user1, "UNAVAILABLE"), undefined);
        assert.equal(getState(user2, "UNAVAILABLE"), undefined);

        assert.equal(getEvents(user1, "CYCLE").length, 1);
        assert.equal(getEvents(user2, "CYCLE").length, 1);
    });

    await t.test("Insufficient daily history does not update signal state", async () => {
        addToWatchlist(user1, "SHORT");

        const summary = await runTradingSignalCycle({
            fetchData: async () => ({
                history: makeHistory(20)
            }),
            wait: async () => {}
        });

        assert.equal(summary.symbolsChecked, 0);
        assert.equal(summary.usersEvaluated, 0);
        assert.equal(summary.eventsCreated, 0);

        // The scanner evaluates every ticker in the shared test watchlists.
        // CYCLE, UNAVAILABLE, and SHORT all have insufficient history here.
        assert.equal(summary.errors, 3);

        assert.equal(getState(user1, "SHORT"), undefined);
        assert.equal(getEvents(user1, "SHORT").length, 0);
    });
});
