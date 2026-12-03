import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Create an isolated database before importing application modules.
const temporaryDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), "taskspace-stock-alert-tests-")
);

process.env.TASKSPACE_DB_PATH = path.join(
    temporaryDirectory,
    "alerts-test.db"
);

process.env.NODE_ENV = "test";

const { default: db } = await import("../src/db.js");
const { evaluateAlertsForSymbol } = await import(
    "../src/stock-alert-monitor.js"
);

// Match the production alert table structure.
db.exec(`
    CREATE TABLE stock_price_alerts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        symbol TEXT NOT NULL,
        condition TEXT NOT NULL
            CHECK (condition IN ('above', 'below')),
        target_price REAL NOT NULL CHECK (target_price > 0),
        enabled INTEGER NOT NULL DEFAULT 1,
        triggered INTEGER NOT NULL DEFAULT 0,
        last_price REAL,
        triggered_at TEXT,
        created_at TEXT NOT NULL DEFAULT (
            strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        ),
        FOREIGN KEY (user_id)
            REFERENCES users(id)
            ON DELETE CASCADE
    );

    CREATE TABLE stock_price_alert_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        alert_id INTEGER NOT NULL,
        symbol TEXT NOT NULL,
        condition TEXT NOT NULL
            CHECK (condition IN ('above', 'below')),
        target_price REAL NOT NULL CHECK (target_price > 0),
        trigger_price REAL NOT NULL CHECK (trigger_price > 0),
        triggered_at TEXT NOT NULL,
        FOREIGN KEY (user_id)
            REFERENCES users(id)
            ON DELETE CASCADE
    );
`);

const userId = Number(
    db.prepare(`
        INSERT INTO users (username, password_hash)
        VALUES (?, ?)
    `).run("monitor_test_user", "test-password-hash").lastInsertRowid
);

function createAlert(symbol, condition, targetPrice, options = {}) {
    const result = db.prepare(`
        INSERT INTO stock_price_alerts (
            user_id,
            symbol,
            condition,
            target_price,
            enabled,
            triggered
        )
        VALUES (?, ?, ?, ?, ?, ?)
    `).run(
        userId,
        symbol,
        condition,
        targetPrice,
        options.enabled ?? 1,
        options.triggered ?? 0
    );

    return Number(result.lastInsertRowid);
}

function getAlert(id) {
    return db.prepare(`
        SELECT *
        FROM stock_price_alerts
        WHERE id = ?
    `).get(id);
}

after(() => {
    db.close();
    fs.rmSync(temporaryDirectory, {
        recursive: true,
        force: true
    });
});

test("Stock alert monitor price evaluation", async (t) => {
    await t.test("An above alert triggers when price reaches its target", () => {
        const id = createAlert("TESTA", "above", 150);
        const timestamp = "2026-12-03T12:00:00.000Z";

        const result = evaluateAlertsForSymbol(
            "TESTA",
            150,
            timestamp
        );

        const alert = getAlert(id);

        assert.deepEqual(result, {
            checked: 1,
            triggered: 1
        });
        assert.equal(alert.triggered, 1);
        assert.equal(alert.last_price, 150);
        assert.equal(alert.triggered_at, timestamp);

        const event = db.prepare(`
            SELECT *
            FROM stock_price_alert_events
            WHERE alert_id = ?
        `).get(id);

        assert.ok(event);
        assert.equal(event.user_id, userId);
        assert.equal(event.symbol, "TESTA");
        assert.equal(event.condition, "above");
        assert.equal(event.target_price, 150);
        assert.equal(event.trigger_price, 150);
        assert.equal(event.triggered_at, timestamp);
    });

    await t.test("A below alert triggers when price reaches its target", () => {
        const id = createAlert("TESTB", "below", 80);

        const result = evaluateAlertsForSymbol("TESTB", 75);
        const alert = getAlert(id);

        assert.deepEqual(result, {
            checked: 1,
            triggered: 1
        });
        assert.equal(alert.triggered, 1);
        assert.equal(alert.last_price, 75);
        assert.ok(alert.triggered_at);
    });

    await t.test("An alert remains active when its target is not reached", () => {
        const id = createAlert("TESTC", "above", 200);

        const result = evaluateAlertsForSymbol("TESTC", 150);
        const alert = getAlert(id);

        assert.deepEqual(result, {
            checked: 1,
            triggered: 0
        });
        assert.equal(alert.triggered, 0);
        assert.equal(alert.last_price, 150);
        assert.equal(alert.triggered_at, null);
    });

    await t.test("Multiple alerts for one symbol are evaluated independently", () => {
        const aboveId = createAlert("TESTD", "above", 100);
        const belowId = createAlert("TESTD", "below", 90);
        const unrelatedId = createAlert("TESTE", "above", 200);

        const result = evaluateAlertsForSymbol("TESTD", 110);

        assert.deepEqual(result, {
            checked: 2,
            triggered: 1
        });

        assert.equal(getAlert(aboveId).triggered, 1);
        assert.equal(getAlert(belowId).triggered, 0);

        // A different ticker must not be modified.
        assert.equal(getAlert(unrelatedId).last_price, null);
        assert.equal(getAlert(unrelatedId).triggered, 0);
    });

    await t.test("Disabled and previously triggered alerts are skipped", () => {
        const disabledId = createAlert(
            "TESTF",
            "above",
            100,
            { enabled: 0 }
        );

        const previouslyTriggeredId = createAlert(
            "TESTF",
            "above",
            100,
            { triggered: 1 }
        );

        const result = evaluateAlertsForSymbol("TESTF", 150);

        assert.deepEqual(result, {
            checked: 0,
            triggered: 0
        });

        assert.equal(getAlert(disabledId).last_price, null);
        assert.equal(getAlert(previouslyTriggeredId).last_price, null);
    });

    await t.test("Invalid symbols and prices are rejected", () => {
        assert.throws(
            () => evaluateAlertsForSymbol("", 100),
            /Invalid symbol or price/
        );

        assert.throws(
            () => evaluateAlertsForSymbol("TESTG", 0),
            /Invalid symbol or price/
        );

        assert.throws(
            () => evaluateAlertsForSymbol("TESTG", Number.NaN),
            /Invalid symbol or price/
        );

        assert.throws(
            () => evaluateAlertsForSymbol("TESTG", Number.POSITIVE_INFINITY),
            /Invalid symbol or price/
        );
    });
});
