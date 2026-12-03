import db from "./db.js";
import { getFinnhubQuote } from "./stocks.js";

const INITIAL_DELAY_MS = 5000;
const CYCLE_INTERVAL_MS = 60_000;
const REQUEST_INTERVAL_MS = 1100;

let timer = null;
let running = false;
let stopped = true;

// Evaluate all active alerts for one ticker in a single transaction.
export function evaluateAlertsForSymbol(
    symbol,
    price,
    timestamp = new Date().toISOString()
) {
    if (
        typeof symbol !== "string" ||
        !symbol.trim() ||
        !Number.isFinite(price) ||
        price <= 0
    ) {
        throw new Error("Invalid symbol or price supplied to alert evaluator.");
    }

    const checkedAt =
        typeof timestamp === "string" && !Number.isNaN(Date.parse(timestamp))
            ? timestamp
            : new Date().toISOString();

    const transaction = db.transaction(() => {
        const alerts = db.prepare(`
            SELECT id, user_id, symbol, condition, target_price
            FROM stock_price_alerts
            WHERE symbol = ?
              AND enabled = 1
              AND triggered = 0
        `).all(symbol);

        const update = db.prepare(`
            UPDATE stock_price_alerts
            SET last_price = ?,
                triggered = ?,
                triggered_at = ?
            WHERE id = ?
              AND enabled = 1
              AND triggered = 0
        `);

        const recordEvent = db.prepare(`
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

        let triggeredCount = 0;

        for (const alert of alerts) {
            const shouldTrigger =
                (alert.condition === "above" &&
                    price >= alert.target_price) ||
                (alert.condition === "below" &&
                    price <= alert.target_price);

            update.run(
                price,
                shouldTrigger ? 1 : 0,
                shouldTrigger ? checkedAt : null,
                alert.id
            );

            if (shouldTrigger) {
                recordEvent.run(
                    alert.user_id,
                    alert.id,
                    alert.symbol,
                    alert.condition,
                    alert.target_price,
                    price,
                    checkedAt
                );

                triggeredCount += 1;
            }
        }

        return {
            checked: alerts.length,
            triggered: triggeredCount
        };
    });

    return transaction();
}

async function runMonitorCycle() {
    const symbols = db.prepare(`
        SELECT DISTINCT symbol
        FROM stock_price_alerts
        WHERE enabled = 1
          AND triggered = 0
        ORDER BY symbol
    `).all().map((row) => row.symbol);

    for (let index = 0; index < symbols.length; index += 1) {
        if (stopped) {
            break;
        }

        if (index > 0) {
            await new Promise((resolve) =>
                setTimeout(resolve, REQUEST_INTERVAL_MS)
            );
        }

        if (stopped) {
            break;
        }

        const symbol = symbols[index];

        try {
            const quote = await getFinnhubQuote(symbol);

            // Do not access the database if shutdown began during the request.
            if (stopped) {
                break;
            }

            const result = evaluateAlertsForSymbol(
                quote.symbol,
                quote.price,
                quote.timestamp
            );

            if (result.triggered > 0) {
                console.info(
                    `[stock-alert-monitor] ${symbol}: ` +
                    `${result.triggered} alert(s) triggered.`
                );
            }
        } catch (error) {
            console.warn(
                `[stock-alert-monitor] ${symbol}: ${error.message}`
            );
        }
    }
}

async function runAndScheduleNextCycle() {
    if (stopped || running) {
        return;
    }

    running = true;
    const startedAt = Date.now();

    try {
        await runMonitorCycle();
    } catch (error) {
        console.error(
            `[stock-alert-monitor] Cycle failed: ${error.message}`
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

export function startStockAlertMonitor() {
    if (
        process.env.NODE_ENV === "test" ||
        !process.env.FINNHUB_API_KEY?.trim() ||
        !stopped ||
        running
    ) {
        return false;
    }

    stopped = false;

    timer = setTimeout(runAndScheduleNextCycle, INITIAL_DELAY_MS);
    timer.unref?.();

    console.log("[stock-alert-monitor] Background monitoring scheduled.");

    return true;
}

export function stopStockAlertMonitor() {
    stopped = true;

    if (timer) {
        clearTimeout(timer);
        timer = null;
    }
}