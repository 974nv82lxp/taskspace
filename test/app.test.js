
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const PORT = 43127;
const TEST_DATABASE_PATH = path.resolve(
    process.cwd(),
    "data",
    "taskspace-test.db"
);
const BASE_URL = `http://127.0.0.1:${PORT}`;
const TEST_SECRET = randomBytes(48).toString("hex");
const suffix = randomBytes(5).toString("hex");

const usernameA = `test_a_${suffix}`;
const usernameB = `test_b_${suffix}`;
const password = "TestPassword123!";

let serverProcess;
let cookieA;
let cookieB;
let taskId;
let secondTaskId;

async function request(endpoint, options = {}) {
    const response = await fetch(`${BASE_URL}${endpoint}`, {
        ...options,
        headers: {
            ...(options.cookie
                ? { Cookie: options.cookie }
                : {}),
            ...(options.body
                ? { "Content-Type": "application/json" }
                : {}),
            ...options.headers
        }
    });

    const data = await response.json().catch(() => ({}));

    return {
        status: response.status,
        data,
        cookie: response.headers.get("set-cookie")?.split(";")[0]
    };
}

async function waitForServer() {
    const deadline = Date.now() + 15000;

    while (Date.now() < deadline) {
        if (serverProcess.exitCode !== null) {
            throw new Error(
                `Server exited unexpectedly with code ${serverProcess.exitCode}.`
            );
        }

        try {
            const response = await fetch(`${BASE_URL}/api/health`);

            if (response.ok) {
                return;
            }
        } catch {
            // The server may not have started yet.
        }

        await new Promise((resolve) => setTimeout(resolve, 250));
    }

    throw new Error(
        "Server did not start within 15 seconds. Check whether the test port is already in use."
    );
}

test("TaskSpace backend integration and security checks", async (t) => {
    serverProcess = spawn(
        process.execPath,
        ["--import", pathToFileURL(path.resolve(process.cwd(), "test", "finnhub-mock.js")).href, "src/server.js"],
        {
            cwd: process.cwd(),
            env: {
                ...process.env,
                PORT: String(PORT),
                SESSION_SECRET: TEST_SECRET,
                NODE_ENV: "test",
                TASKSPACE_DB_PATH: TEST_DATABASE_PATH,
                FINNHUB_API_KEY: "taskspace-test-only-key"
            },
            stdio: "ignore"
        }
    );

    await waitForServer();

    await t.test("Health endpoint returns OK", async () => {
        const result = await request("/api/health");

        assert.equal(result.status, 200);
        assert.equal(result.data.status, "ok");
        assert.equal(result.data.application, "TaskSpace");
    });

    await t.test("Unauthenticated users cannot list tasks", async () => {
        const result = await request("/api/tasks");

        assert.equal(result.status, 401);
    });

    await t.test("Unauthenticated users cannot access market overview", async () => {
        const result = await request("/api/stocks/market-overview");

        assert.equal(result.status, 401);
    });

    await t.test("Unauthenticated users cannot access market breadth", async () => {
        const result = await request("/api/stocks/market-breadth");

        assert.equal(result.status, 401);
    });

    await t.test("Unauthenticated users cannot access market movers", async () => {
        const result = await request("/api/stocks/market-movers");

        assert.equal(result.status, 401);
    });
    await t.test("Registration rejects invalid usernames", async () => {
        const result = await request("/api/auth/register", {
            method: "POST",
            body: JSON.stringify({
                username: "ab",
                password
            })
        });

        assert.equal(result.status, 400);
    });

    await t.test("User A can register", async () => {
        const result = await request("/api/auth/register", {
            method: "POST",
            body: JSON.stringify({
                username: usernameA,
                password
            })
        });

        assert.equal(result.status, 201);
        assert.equal(result.data.user.username, usernameA);
        assert.ok(result.cookie);

        cookieA = result.cookie;
    });

    await t.test("Duplicate usernames are rejected", async () => {
        const result = await request("/api/auth/register", {
            method: "POST",
            body: JSON.stringify({
                username: usernameA.toUpperCase(),
                password
            })
        });

        assert.equal(result.status, 409);
    });

    await t.test("User A can create a categorized task", async () => {
        const result = await request("/api/tasks", {
            method: "POST",
            cookie: cookieA,
            body: JSON.stringify({
                title: "Automated security test task",
                category: "Work",
                priority: "high",
                due_date: "2030-05-20"
            })
        });

        assert.equal(result.status, 201);
        assert.equal(
            result.data.task.title,
            "Automated security test task"
        );
        assert.equal(result.data.task.category, "Work");
        assert.equal(result.data.task.priority, "high");
        assert.equal(result.data.task.due_date, "2030-05-20");

        taskId = result.data.task.id;
    });

    await t.test("User A can create a task in another category", async () => {
        const result = await request("/api/tasks", {
            method: "POST",
            cookie: cookieA,
            body: JSON.stringify({
                title: "Study category test task",
                category: "Study",
                priority: "medium"
            })
        });

        assert.equal(result.status, 201);
        assert.equal(result.data.task.category, "Study");

        secondTaskId = result.data.task.id;
    });

    await t.test("Category filter returns only matching tasks", async () => {
        const result = await request("/api/tasks?category=Work", {
            cookie: cookieA
        });

        assert.equal(result.status, 200);
        assert.equal(result.data.tasks.length, 1);
        assert.equal(result.data.tasks[0].id, taskId);
        assert.equal(result.data.tasks[0].category, "Work");
    });

    await t.test("Study filter returns the Study task", async () => {
        const result = await request("/api/tasks?category=Study", {
            cookie: cookieA
        });

        assert.equal(result.status, 200);
        assert.equal(result.data.tasks.length, 1);
        assert.equal(result.data.tasks[0].id, secondTaskId);
        assert.equal(result.data.tasks[0].category, "Study");
    });

    await t.test("Invalid task categories are rejected", async () => {
        const result = await request("/api/tasks", {
            method: "POST",
            cookie: cookieA,
            body: JSON.stringify({
                title: "Invalid category test",
                category: "InvalidCategory"
            })
        });

        assert.equal(result.status, 400);
    });

    await t.test("User A can change a task category", async () => {
        const result = await request(`/api/tasks/${taskId}`, {
            method: "PATCH",
            cookie: cookieA,
            body: JSON.stringify({
                category: "Personal"
            })
        });

        assert.equal(result.status, 200);
        assert.equal(result.data.task.category, "Personal");
    });

    await t.test("Invalid category updates are rejected", async () => {
        const result = await request(`/api/tasks/${taskId}`, {
            method: "PATCH",
            cookie: cookieA,
            body: JSON.stringify({
                category: "InvalidCategory"
            })
        });

        assert.equal(result.status, 400);
    });

    await t.test("User B can register independently", async () => {
        const result = await request("/api/auth/register", {
            method: "POST",
            body: JSON.stringify({
                username: usernameB,
                password
            })
        });

        assert.equal(result.status, 201);
        assert.ok(result.cookie);

        cookieB = result.cookie;
    });

    await t.test("Trading signal API requires authentication", async () => {
        for (const endpoint of [
            "/api/trading-signals",
            "/api/trading-signals/events",
            "/api/trading-signals/events/latest-id",
            "/api/trading-signals/events/recent"
        ]) {
            const result = await request(endpoint);
            assert.equal(result.status, 401, `${endpoint} should require login.`);
        }
    });

    await t.test("Trading signal API isolates states and events by user", async () => {
        const testDb = new Database(TEST_DATABASE_PATH);

        try {
            const userAId = testDb.prepare(
                "SELECT id FROM users WHERE username = ?"
            ).get(usernameA).id;

            const userBId = testDb.prepare(
                "SELECT id FROM users WHERE username = ?"
            ).get(usernameB).id;

            const insertState = testDb.prepare(`
                INSERT INTO trading_signal_states (
                    user_id, symbol, signal, score, price,
                    indicators_json, reasons_json, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            `);

            const timestamp = new Date().toISOString();
            const indicators = JSON.stringify({
                rsi: 55,
                sma20: 100,
                sma50: 98,
                ema20: 101,
                macd: 1.2,
                signal: 0.8,
                histogram: 0.4
            });

            insertState.run(
                userAId, "AAPL", "BUY BIAS", 60, 210,
                indicators, JSON.stringify(["Test BUY state"]), timestamp
            );

            insertState.run(
                userAId, "MSFT", "HOLD", 0, 420,
                indicators, JSON.stringify(["Test HOLD state"]), timestamp
            );

            insertState.run(
                userBId, "NVDA", "SELL BIAS", -50, 140,
                indicators, JSON.stringify(["Test SELL state"]), timestamp
            );

            const insertEvent = testDb.prepare(`
                INSERT INTO trading_signal_events (
                    user_id, symbol, previous_signal,
                    signal, score, price, created_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?)
            `);

            const eventA1 = insertEvent.run(
                userAId, "AAPL", null, "BUY BIAS", 60, 210, timestamp
            );

            insertEvent.run(
                userBId, "NVDA", null, "SELL BIAS", -50, 140, timestamp
            );

            const eventA2 = insertEvent.run(
                userAId, "MSFT", "HOLD", "SELL BIAS", -45, 415, timestamp
            );

            const statesA = await request("/api/trading-signals", {
                cookie: cookieA
            });

            assert.equal(statesA.status, 200);
            assert.deepEqual(
                statesA.data.signals.map((item) => item.symbol).sort(),
                ["AAPL", "MSFT"]
            );

            const statesB = await request("/api/trading-signals", {
                cookie: cookieB
            });

            assert.equal(statesB.status, 200);
            assert.deepEqual(
                statesB.data.signals.map((item) => item.symbol),
                ["NVDA"]
            );

            const eventsA = await request(
                "/api/trading-signals/events?after_id=0&limit=1",
                { cookie: cookieA }
            );

            assert.equal(eventsA.status, 200);
            assert.equal(eventsA.data.events.length, 1);
            assert.equal(eventsA.data.events[0].id, Number(eventA1.lastInsertRowid));
            assert.equal(eventsA.data.events[0].symbol, "AAPL");

            const nextEventA = await request(
                `/api/trading-signals/events?after_id=${eventA1.lastInsertRowid}`,
                { cookie: cookieA }
            );

            assert.equal(nextEventA.status, 200);
            assert.equal(nextEventA.data.events.length, 1);
            assert.equal(nextEventA.data.events[0].id, Number(eventA2.lastInsertRowid));
            assert.equal(nextEventA.data.events[0].symbol, "MSFT");

            const recentA = await request(
                "/api/trading-signals/events/recent?limit=2",
                { cookie: cookieA }
            );

            assert.equal(recentA.status, 200);
            assert.deepEqual(
                recentA.data.events.map((item) => item.symbol),
                ["MSFT", "AAPL"]
            );

            const recentB = await request(
                "/api/trading-signals/events/recent?limit=2",
                { cookie: cookieB }
            );

            assert.equal(recentB.status, 200);
            assert.deepEqual(
                recentB.data.events.map((item) => item.symbol),
                ["NVDA"]
            );
            const latestA = await request(
                "/api/trading-signals/events/latest-id",
                { cookie: cookieA }
            );

            assert.equal(latestA.status, 200);
            assert.equal(latestA.data.latestId, Number(eventA2.lastInsertRowid));

            const latestB = await request(
                "/api/trading-signals/events/latest-id",
                { cookie: cookieB }
            );

            assert.equal(latestB.status, 200);
            assert.equal(
                latestB.data.latestId,
                Number(testDb.prepare(`
                    SELECT MAX(id) AS id
                    FROM trading_signal_events
                    WHERE user_id = ?
                `).get(userBId).id)
            );
        } finally {
            testDb.close();
        }
    });

    await t.test("Trading signal API rejects invalid event cursors and limits", async () => {
        for (const query of [
            "?after_id=-1",
            "?after_id=1.5",
            "?after_id=abc",
            "?limit=0",
            "?limit=101",
            "?limit=1.5",
            "?limit=abc"
        ]) {
            const result = await request(
                `/api/trading-signals/events${query}`,
                { cookie: cookieA }
            );

            assert.equal(result.status, 400, `${query} should be rejected.`);
        }
    });
    await t.test("Recent trading signal events reject invalid limits", async () => {
        for (const query of [
            "?limit=0",
            "?limit=101",
            "?limit=1.5",
            "?limit=abc",
            "?limit=-1"
        ]) {
            const result = await request(
                `/api/trading-signals/events/recent${query}`,
                { cookie: cookieA }
            );

            assert.equal(result.status, 400, `${query} should be rejected.`);
        }
    });
    await t.test("Paper-trading endpoints require authentication", async () => {
        for (const endpoint of [
            "/api/paper-trading/account",
            "/api/paper-trading/positions",
            "/api/paper-trading/orders",
            "/api/paper-trading/transactions"
        ]) {
            const result = await request(endpoint);
            assert.equal(result.status, 401, `${endpoint} should require login.`);
        }
    });

    await t.test("Paper-trading account rejects invalid starting capital", async () => {
        const result = await request("/api/paper-trading/account", {
            method: "POST",
            cookie: cookieA,
            body: JSON.stringify({ startingCapital: 999 })
        });

        assert.equal(result.status, 400);
    });

    await t.test("User A can create a paper-trading account", async () => {
        const result = await request("/api/paper-trading/account", {
            method: "POST",
            cookie: cookieA,
            body: JSON.stringify({})
        });

        assert.equal(result.status, 201);
        assert.equal(result.data.account.startingCapital, 100000);
        assert.equal(result.data.account.cashBalance, 100000);
        assert.equal(result.data.account.autoEnabled, false);
    });

    await t.test("A user cannot create a second paper-trading account", async () => {
        const result = await request("/api/paper-trading/account", {
            method: "POST",
            cookie: cookieA,
            body: JSON.stringify({ startingCapital: 25000 })
        });

        assert.equal(result.status, 409);
    });

    await t.test("User B cannot access User A's paper-trading account", async () => {
        const result = await request("/api/paper-trading/account", {
            cookie: cookieB
        });

        assert.equal(result.status, 404);
    });

    await t.test("User B can create an independent paper-trading account", async () => {
        const result = await request("/api/paper-trading/account", {
            method: "POST",
            cookie: cookieB,
            body: JSON.stringify({ startingCapital: 25000 })
        });

        assert.equal(result.status, 201);
        assert.equal(result.data.account.startingCapital, 25000);
        assert.equal(result.data.account.cashBalance, 25000);
    });

    await t.test("Paper-trading account balances remain isolated", async () => {
        const accountA = await request("/api/paper-trading/account", {
            cookie: cookieA
        });
        const accountB = await request("/api/paper-trading/account", {
            cookie: cookieB
        });

        assert.equal(accountA.status, 200);
        assert.equal(accountB.status, 200);
        assert.equal(accountA.data.account.cashBalance, 100000);
        assert.equal(accountB.data.account.cashBalance, 25000);
    });

    await t.test("Paper-trading histories are private to each user", async () => {
        for (const endpoint of [
            "/api/paper-trading/positions",
            "/api/paper-trading/orders",
            "/api/paper-trading/transactions"
        ]) {
            const resultA = await request(endpoint, { cookie: cookieA });
            const resultB = await request(endpoint, { cookie: cookieB });

            assert.equal(resultA.status, 200);
            assert.equal(resultB.status, 200);

            const key = endpoint.split("/").pop();
            assert.deepEqual(resultA.data[key], []);
            assert.deepEqual(resultB.data[key], []);
        }
    });
    await t.test("Paper orders reject requests without a client order ID", async () => {
        const result = await request("/api/paper-trading/orders", {
            method: "POST",
            cookie: cookieA,
            body: JSON.stringify({
                symbol: "AAPL",
                side: "BUY",
                quantity: 1
            })
        });

        assert.equal(result.status, 400);
        assert.match(result.data.error, /clientOrderId/i);
    });

    await t.test("User A can buy 10 shares at the mocked market price", async () => {
        const result = await request("/api/paper-trading/orders", {
            method: "POST",
            cookie: cookieA,
            body: JSON.stringify({
                symbol: "AAPL",
                side: "BUY",
                quantity: 10,
                clientOrderId: "paper-buy-user-a-0001"
            })
        });

        assert.equal(result.status, 201);
        assert.equal(result.data.order.symbol, "AAPL");
        assert.equal(result.data.order.side, "BUY");
        assert.equal(result.data.order.quantity, 10);
        assert.equal(result.data.order.execution_price, 150);
        assert.equal(result.data.order.total_value, 1500);
    });

    await t.test("Repeating a paper order does not execute it twice", async () => {
        const result = await request("/api/paper-trading/orders", {
            method: "POST",
            cookie: cookieA,
            body: JSON.stringify({
                symbol: "AAPL",
                side: "BUY",
                quantity: 10,
                clientOrderId: "paper-buy-user-a-0001"
            })
        });

        assert.equal(result.status, 200);
        assert.equal(result.data.duplicate, true);
        assert.equal(result.data.order.client_order_id, "paper-buy-user-a-0001");

        const account = await request("/api/paper-trading/account", {
            cookie: cookieA
        });

        assert.equal(account.data.account.cashBalance, 98500);

        const positions = await request("/api/paper-trading/positions", {
            cookie: cookieA
        });

        assert.equal(positions.data.positions.length, 1);
        assert.equal(positions.data.positions[0].quantity, 10);
    });

    await t.test("User A can sell 4 shares and realize the correct balance", async () => {
        const result = await request("/api/paper-trading/orders", {
            method: "POST",
            cookie: cookieA,
            body: JSON.stringify({
                symbol: "AAPL",
                side: "SELL",
                quantity: 4,
                clientOrderId: "paper-sell-user-a-0001"
            })
        });

        assert.equal(result.status, 201);
        assert.equal(result.data.order.side, "SELL");
        assert.equal(result.data.order.quantity, 4);
        assert.equal(result.data.order.execution_price, 150);
        assert.equal(result.data.order.total_value, 600);
        assert.equal(result.data.realizedPnl, 0);

        const account = await request("/api/paper-trading/account", {
            cookie: cookieA
        });

        assert.equal(account.data.account.cashBalance, 99100);

        const positions = await request("/api/paper-trading/positions", {
            cookie: cookieA
        });

        assert.equal(positions.data.positions.length, 1);
        assert.equal(positions.data.positions[0].quantity, 6);
        assert.equal(positions.data.positions[0].average_price, 150);
    });

    await t.test("User A cannot sell more shares than they own", async () => {
        const result = await request("/api/paper-trading/orders", {
            method: "POST",
            cookie: cookieA,
            body: JSON.stringify({
                symbol: "AAPL",
                side: "SELL",
                quantity: 7,
                clientOrderId: "paper-oversell-user-a-01"
            })
        });

        assert.equal(result.status, 400);
        assert.match(result.data.error, /cannot sell more shares/i);

        const positions = await request("/api/paper-trading/positions", {
            cookie: cookieA
        });

        assert.equal(positions.data.positions[0].quantity, 6);
    });

    await t.test("User B cannot buy shares beyond available simulated cash", async () => {
        const result = await request("/api/paper-trading/orders", {
            method: "POST",
            cookie: cookieB,
            body: JSON.stringify({
                symbol: "AAPL",
                side: "BUY",
                quantity: 167,
                clientOrderId: "paper-insufficient-user-b-01"
            })
        });

        assert.equal(result.status, 400);
        assert.match(result.data.error, /insufficient simulated cash/i);

        const account = await request("/api/paper-trading/account", {
            cookie: cookieB
        });

        assert.equal(account.data.account.cashBalance, 25000);
    });

    await t.test("Paper order histories and positions remain isolated", async () => {
        const positionsA = await request("/api/paper-trading/positions", {
            cookie: cookieA
        });
        const positionsB = await request("/api/paper-trading/positions", {
            cookie: cookieB
        });

        const ordersA = await request("/api/paper-trading/orders", {
            cookie: cookieA
        });
        const ordersB = await request("/api/paper-trading/orders", {
            cookie: cookieB
        });

        const transactionsA = await request("/api/paper-trading/transactions", {
            cookie: cookieA
        });
        const transactionsB = await request("/api/paper-trading/transactions", {
            cookie: cookieB
        });

        assert.equal(positionsA.data.positions.length, 1);
        assert.equal(positionsA.data.positions[0].quantity, 6);
        assert.deepEqual(positionsB.data.positions, []);

        assert.equal(ordersA.data.orders.length, 2);
        assert.deepEqual(ordersB.data.orders, []);

        assert.equal(transactionsA.data.transactions.length, 2);
        assert.deepEqual(transactionsB.data.transactions, []);
    });
    await t.test("Paper portfolio endpoint requires authentication", async () => {
        const result = await request("/api/paper-trading/portfolio");

        assert.equal(result.status, 401);
    });

    await t.test("Paper portfolio valuation includes cash, positions, and P&L", async () => {
        const result = await request("/api/paper-trading/portfolio", {
            cookie: cookieA
        });

        assert.equal(result.status, 200);
        assert.ok(result.data.portfolio);

        const portfolio = result.data.portfolio;

        assert.equal(portfolio.startingCapital, 100000);
        assert.equal(portfolio.cashBalance, 99100);
        assert.equal(portfolio.totalMarketValue, 900);
        assert.equal(portfolio.totalCostBasis, 900);
        assert.equal(portfolio.totalEquity, 100000);
        assert.equal(portfolio.realizedPnl, 0);
        assert.equal(portfolio.unrealizedPnl, 0);
        assert.equal(portfolio.totalPnl, 0);
        assert.equal(portfolio.totalPnlPercent, 0);
        assert.equal(portfolio.positionCount, 1);

        assert.equal(portfolio.positions.length, 1);
        assert.equal(portfolio.positions[0].symbol, "AAPL");
        assert.equal(portfolio.positions[0].quantity, 6);
        assert.equal(portfolio.positions[0].averagePrice, 150);
        assert.equal(portfolio.positions[0].currentPrice, 150);
        assert.equal(portfolio.positions[0].marketValue, 900);
        assert.equal(portfolio.positions[0].costBasis, 900);
        assert.equal(portfolio.positions[0].unrealizedPnl, 0);
    });

    await t.test("Empty paper portfolio has correct cash-only valuation and remains private", async () => {
        const result = await request("/api/paper-trading/portfolio", {
            cookie: cookieB
        });

        assert.equal(result.status, 200);

        const portfolio = result.data.portfolio;

        assert.equal(portfolio.startingCapital, 25000);
        assert.equal(portfolio.cashBalance, 25000);
        assert.equal(portfolio.totalMarketValue, 0);
        assert.equal(portfolio.totalCostBasis, 0);
        assert.equal(portfolio.totalEquity, 25000);
        assert.equal(portfolio.realizedPnl, 0);
        assert.equal(portfolio.unrealizedPnl, 0);
        assert.equal(portfolio.totalPnl, 0);
        assert.equal(portfolio.totalPnlPercent, 0);
        assert.equal(portfolio.positionCount, 0);
        assert.deepEqual(portfolio.positions, []);
    });


    await t.test("Concurrent duplicate paper orders execute only once", async () => {
        const orderRequest = () => request("/api/paper-trading/orders", {
            method: "POST",
            cookie: cookieA,
            body: JSON.stringify({
                symbol: "MSFT",
                side: "BUY",
                quantity: 3,
                clientOrderId: "paper-concurrent-user-a-01"
            })
        });

        const results = await Promise.all([
            orderRequest(),
            orderRequest()
        ]);

        assert.ok(
            results.every((result) =>
                result.status === 200 || result.status === 201
            ),
            JSON.stringify(results.map((result) => ({
                status: result.status,
                data: result.data
            })))
        );

        assert.equal(
            results.filter((result) => result.status === 201).length,
            1
        );

        assert.equal(
            results.filter((result) => result.data.duplicate === true).length,
            1
        );

        const account = await request("/api/paper-trading/account", {
            cookie: cookieA
        });

        assert.equal(account.data.account.cashBalance, 98650);

        const positions = await request("/api/paper-trading/positions", {
            cookie: cookieA
        });

        const msftPosition = positions.data.positions.find(
            (position) => position.symbol === "MSFT"
        );

        assert.ok(msftPosition);
        assert.equal(msftPosition.quantity, 3);

        const orders = await request("/api/paper-trading/orders", {
            cookie: cookieA
        });

        assert.equal(
            orders.data.orders.filter(
                (order) =>
                    order.client_order_id === "paper-concurrent-user-a-01"
            ).length,
            1
        );

        const transactions = await request("/api/paper-trading/transactions", {
            cookie: cookieA
        });

        assert.equal(
            transactions.data.transactions.filter(
                (transaction) =>
                    transaction.symbol === "MSFT"
            ).length,
            1
        );
    });

    await t.test("Stock alert history is authenticated, private, ordered, and limited", async () => {
        const unauthenticated = await request("/api/stock-alerts/history");
        assert.equal(unauthenticated.status, 401);

        for (const invalidLimit of ["0", "101", "abc", "1.5", "-1", "1&limit=2"]) {
            const result = await request(
                `/api/stock-alerts/history?limit=${invalidLimit}`,
                { cookie: cookieA }
            );

            assert.equal(result.status, 400, `Expected limit ${invalidLimit} to be rejected.`);
        }

        for (const invalidOffset of ["-1", "01", "abc", "1.5", "1&offset=2"]) {
            const result = await request(
                `/api/stock-alerts/history?offset=${invalidOffset}`,
                { cookie: cookieA }
            );

            assert.equal(
                result.status,
                400,
                `Expected offset ${invalidOffset} to be rejected.`
            );
        }

        const testDb = new Database(TEST_DATABASE_PATH);

        try {
            const users = testDb.prepare(`
                SELECT id, username
                FROM users
                WHERE username IN (?, ?)
            `).all(usernameA, usernameB);

            const userIds = new Map(
                users.map((user) => [user.username, user.id])
            );

            assert.ok(userIds.has(usernameA));
            assert.ok(userIds.has(usernameB));

            const insertEvent = testDb.prepare(`
                INSERT INTO stock_price_alert_events (
                    user_id,
                    alert_id,
                    symbol,
                    condition,
                    target_price,
                    trigger_price,
                    triggered_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?)
            `);

            insertEvent.run(
                userIds.get(usernameA),
                900001,
                "AAPL",
                "above",
                200,
                201,
                "2026-12-01T10:00:00.000Z"
            );

            insertEvent.run(
                userIds.get(usernameA),
                900002,
                "MSFT",
                "below",
                400,
                399,
                "2026-12-02T10:00:00.000Z"
            );

            insertEvent.run(
                userIds.get(usernameB),
                900003,
                "NVDA",
                "above",
                180,
                181,
                "2026-12-03T10:00:00.000Z"
            );
        } finally {
            testDb.close();
        }

        const historyA = await request("/api/stock-alerts/history", {
            cookie: cookieA
        });

        assert.equal(historyA.status, 200);
        assert.equal(historyA.data.limit, 50);
        assert.equal(historyA.data.events.length, 2);
        assert.deepEqual(
            historyA.data.events.map((event) => event.symbol),
            ["MSFT", "AAPL"]
        );
        assert.equal(historyA.data.events[0].condition, "below");
        assert.equal(historyA.data.events[0].targetPrice, 400);
        assert.equal(historyA.data.events[0].triggerPrice, 399);
        assert.ok(historyA.data.events[0].triggeredAt);

        const limitedHistory = await request(
            "/api/stock-alerts/history?limit=1",
            { cookie: cookieA }
        );

        assert.equal(limitedHistory.status, 200);
        assert.equal(limitedHistory.data.limit, 1);
        assert.equal(limitedHistory.data.events.length, 1);
        assert.equal(limitedHistory.data.events[0].symbol, "MSFT");

        const pageOne = await request(
            "/api/stock-alerts/history?limit=1&offset=0",
            { cookie: cookieA }
        );

        assert.equal(pageOne.status, 200);
        assert.equal(pageOne.data.offset, 0);
        assert.equal(pageOne.data.events.length, 1);
        assert.equal(pageOne.data.events[0].symbol, "MSFT");
        assert.equal(pageOne.data.hasMore, true);

        const pageTwo = await request(
            "/api/stock-alerts/history?limit=1&offset=1",
            { cookie: cookieA }
        );

        assert.equal(pageTwo.status, 200);
        assert.equal(pageTwo.data.offset, 1);
        assert.equal(pageTwo.data.events.length, 1);
        assert.equal(pageTwo.data.events[0].symbol, "AAPL");
        assert.equal(pageTwo.data.hasMore, false);

        const pageThree = await request(
            "/api/stock-alerts/history?limit=1&offset=2",
            { cookie: cookieA }
        );

        assert.equal(pageThree.status, 200);
        assert.equal(pageThree.data.events.length, 0);
        assert.equal(pageThree.data.hasMore, false);

        const historyB = await request("/api/stock-alerts/history", {
            cookie: cookieB
        });

        assert.equal(historyB.status, 200);
        assert.equal(historyB.data.events.length, 1);
        assert.equal(historyB.data.events[0].symbol, "NVDA");
    });
    await t.test("Deleting an alert preserves its trigger history", async () => {
        const created = await request("/api/stock-alerts", {
            method: "POST",
            cookie: cookieA,
            body: JSON.stringify({
                symbol: "TSLA",
                condition: "above",
                targetPrice: 300
            })
        });

        assert.equal(created.status, 201);
        assert.ok(created.data.alert.id);

        const alertId = created.data.alert.id;


        const testDb = new Database(TEST_DATABASE_PATH);

        try {
            const user = testDb.prepare(`
                SELECT id
                FROM users
                WHERE username = ?
            `).get(usernameA);

            assert.ok(user);

            testDb.prepare(`
                INSERT INTO stock_price_alert_events (
                    user_id,
                    alert_id,
                    symbol,
                    condition,
                    target_price,
                    trigger_price,
                    triggered_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?)
            `).run(
                user.id,
                alertId,
                "TSLA",
                "above",
                300,
                301,
                "2026-12-03T12:00:00.000Z"
            );
        } finally {
            testDb.close();
        }

        const deleted = await request(
            `/api/stock-alerts/${alertId}`,
            {
                method: "DELETE",
                cookie: cookieA
            }
        );

        assert.equal(deleted.status, 200);

        const history = await request(
            "/api/stock-alerts/history",
            { cookie: cookieA }
        );

        assert.equal(history.status, 200);

        const preservedEvent = history.data.events.find(
            event => event.alertId === alertId
        );

        assert.ok(preservedEvent, "Expected history to survive alert deletion.");
        assert.equal(preservedEvent.symbol, "TSLA");
        assert.equal(preservedEvent.targetPrice, 300);
        assert.equal(preservedEvent.triggerPrice, 301);
    });
    await t.test("User B cannot see User A's tasks or categories", async () => {
        const result = await request("/api/tasks", {
            cookie: cookieB
        });

        assert.equal(result.status, 200);
        assert.equal(result.data.tasks.length, 0);
    });

    await t.test("User B cannot modify User A's task", async () => {
        const result = await request(`/api/tasks/${taskId}`, {
            method: "PATCH",
            cookie: cookieB,
            body: JSON.stringify({ completed: true })
        });

        assert.equal(result.status, 404);
    });

    await t.test("User B cannot delete User A's task", async () => {
        const result = await request(`/api/tasks/${taskId}`, {
            method: "DELETE",
            cookie: cookieB
        });

        assert.equal(result.status, 404);
    });

    await t.test("User A can complete their own task", async () => {
        const result = await request(`/api/tasks/${taskId}`, {
            method: "PATCH",
            cookie: cookieA,
            body: JSON.stringify({ completed: true })
        });

        assert.equal(result.status, 200);
        assert.equal(result.data.task.completed, 1);
    });

    await t.test("User A can delete their own task", async () => {
        const result = await request(`/api/tasks/${taskId}`, {
            method: "DELETE",
            cookie: cookieA
        });

        assert.equal(result.status, 200);
    });

    await t.test("User A can delete their second test task", async () => {
        const result = await request(`/api/tasks/${secondTaskId}`, {
            method: "DELETE",
            cookie: cookieA
        });

        assert.equal(result.status, 200);
    });

    await t.test("Login works with the registered account", async () => {
        const result = await request("/api/auth/login", {
            method: "POST",
            body: JSON.stringify({
                username: usernameA,
                password
            })
        });

        assert.equal(result.status, 200);
        assert.equal(result.data.user.username, usernameA);
        assert.ok(result.cookie);
        cookieA = result.cookie;
    });

    await t.test("Authenticated session survives server restart", async () => {
        const previousServer = serverProcess;

        await new Promise((resolve, reject) => {
            const timeout = setTimeout(() => {
                reject(new Error("Test server did not stop within 5 seconds."));
            }, 5000);

            previousServer.once("exit", () => {
                clearTimeout(timeout);
                resolve();
            });

            previousServer.kill("SIGTERM");
        });

        serverProcess = spawn(
            process.execPath,
            ["--import", pathToFileURL(path.resolve(process.cwd(), "test", "finnhub-mock.js")).href, "src/server.js"],
            {
                cwd: process.cwd(),
                env: {
                    ...process.env,
                    PORT: String(PORT),
                    SESSION_SECRET: TEST_SECRET,
                    NODE_ENV: "test",
                    TASKSPACE_DB_PATH: TEST_DATABASE_PATH,
                FINNHUB_API_KEY: "taskspace-test-only-key"
                },
                stdio: "ignore"
            }
        );

        await waitForServer();

        const result = await request("/api/auth/me", {
            cookie: cookieA
        });

        assert.equal(result.status, 200);
        assert.equal(result.data.user.username, usernameA);
    });
    await t.test("Incorrect passwords are rejected", async () => {
        const result = await request("/api/auth/login", {
            method: "POST",
            body: JSON.stringify({
                username: usernameA,
                password: "WrongPassword123!"
            })
        });

        assert.equal(result.status, 401);
    });

    await t.test("Suspended users cannot access protected routes", async () => {
        const testDb = new Database(TEST_DATABASE_PATH);

        try {
            testDb.prepare(`
                UPDATE users
                SET is_suspended = 1
                WHERE username = ?
            `).run(usernameA);
        } finally {
            testDb.close();
        }

        try {
            const result = await request("/api/tasks", {
                cookie: cookieA
            });

            assert.equal(result.status, 403);
            assert.equal(result.data.error, "Your account is suspended.");
        } finally {
            const restoreDb = new Database(TEST_DATABASE_PATH);

            try {
                restoreDb.prepare(`
                    UPDATE users
                    SET is_suspended = 0
                    WHERE username = ?
                `).run(usernameA);
            } finally {
                restoreDb.close();
            }
        }
    });
    await t.test("Deleted users cannot use an existing session", async () => {
        const testDb = new Database(TEST_DATABASE_PATH);

        try {
            const result = testDb.prepare(`
                DELETE FROM users
                WHERE username = ?
            `).run(usernameA);

            assert.equal(result.changes, 1);
        } finally {
            testDb.close();
        }

        const result = await request("/api/tasks", {
            cookie: cookieA
        });

        assert.equal(result.status, 401);
        assert.equal(
            result.data.error,
            "Your session is invalid. Please log in again."
        );
    });
});

after(async () => {
    if (serverProcess && serverProcess.exitCode === null) {
        serverProcess.kill("SIGTERM");

        await new Promise((resolve) => {
            const timeout = setTimeout(resolve, 3000);

            serverProcess.once("exit", () => {
                clearTimeout(timeout);
                resolve();
            });
        });
    }

    // Clean up only the separate test database.
    if (fs.existsSync(TEST_DATABASE_PATH)) {

        const testDb = new Database(TEST_DATABASE_PATH);
        testDb.pragma("foreign_keys = ON");

        try {
            testDb.prepare(`
                DELETE FROM users
                WHERE username IN (?, ?)
            `).run(usernameA, usernameB);
        } finally {
            testDb.close();
        }
    }
});
