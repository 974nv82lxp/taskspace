import express from "express";

import db from "./db.js";
import { getFinnhubQuote } from "./stocks.js";

const router = express.Router();

const DEFAULT_CAPITAL = 100000;
const MAX_CAPITAL = 1000000000;
const MAX_ORDER_QUANTITY = 1000000;
const SYMBOL_PATTERN = /^[A-Z0-9.^_-]{1,20}$/;

db.exec(`
    CREATE TABLE IF NOT EXISTS paper_trading_accounts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL UNIQUE,
        starting_capital REAL NOT NULL CHECK (starting_capital > 0),
        cash_balance REAL NOT NULL CHECK (cash_balance >= 0),
        auto_enabled INTEGER NOT NULL DEFAULT 0
            CHECK (auto_enabled IN (0, 1)),
        max_position_pct REAL NOT NULL DEFAULT 10
            CHECK (max_position_pct > 0 AND max_position_pct <= 100),
        stop_loss_pct REAL NOT NULL DEFAULT 5
            CHECK (stop_loss_pct > 0 AND stop_loss_pct <= 100),
        take_profit_pct REAL NOT NULL DEFAULT 10
            CHECK (take_profit_pct > 0 AND take_profit_pct <= 100),
        created_at TEXT NOT NULL DEFAULT (
            strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        ),
        updated_at TEXT NOT NULL DEFAULT (
            strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        ),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS paper_trading_positions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        symbol TEXT NOT NULL,
        quantity REAL NOT NULL CHECK (quantity > 0),
        average_price REAL NOT NULL CHECK (average_price > 0),
        realized_pnl REAL NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL DEFAULT (
            strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        ),
        UNIQUE (user_id, symbol),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS paper_trading_orders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        client_order_id TEXT NOT NULL,
        symbol TEXT NOT NULL,
        side TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
        quantity REAL NOT NULL CHECK (quantity > 0),
        execution_price REAL NOT NULL CHECK (execution_price > 0),
        total_value REAL NOT NULL CHECK (total_value > 0),
        quote_timestamp TEXT,
        status TEXT NOT NULL DEFAULT 'EXECUTED',
        created_at TEXT NOT NULL DEFAULT (
            strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        ),
        UNIQUE (user_id, client_order_id),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS paper_trading_transactions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        order_id INTEGER NOT NULL,
        symbol TEXT NOT NULL,
        side TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
        quantity REAL NOT NULL CHECK (quantity > 0),
        execution_price REAL NOT NULL CHECK (execution_price > 0),
        total_value REAL NOT NULL CHECK (total_value > 0),
        realized_pnl REAL NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (
            strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        ),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (order_id) REFERENCES paper_trading_orders(id)
            ON DELETE RESTRICT
    );

    CREATE INDEX IF NOT EXISTS idx_paper_positions_user
        ON paper_trading_positions(user_id);

    CREATE INDEX IF NOT EXISTS idx_paper_orders_user_created
        ON paper_trading_orders(user_id, created_at DESC, id DESC);

    CREATE INDEX IF NOT EXISTS idx_paper_transactions_user_created
        ON paper_trading_transactions(user_id, created_at DESC, id DESC);
`);

function roundMoney(value) {
    return Math.round((value + Number.EPSILON) * 100) / 100;
}

function validCapital(value) {
    return typeof value === "number" &&
        Number.isFinite(value) &&
        value >= 1000 &&
        value <= MAX_CAPITAL;
}

function publicAccount(account) {
    if (!account) return null;

    return {
        id: account.id,
        startingCapital: account.starting_capital,
        cashBalance: account.cash_balance,
        autoEnabled: Boolean(account.auto_enabled),
        maxPositionPct: account.max_position_pct,
        stopLossPct: account.stop_loss_pct,
        takeProfitPct: account.take_profit_pct,
        createdAt: account.created_at,
        updatedAt: account.updated_at
    };
}

function getAccount(userId) {
    return db.prepare(`
        SELECT *
        FROM paper_trading_accounts
        WHERE user_id = ?
    `).get(userId);
}

function getOrder(userId, clientOrderId) {
    return db.prepare(`
        SELECT *
        FROM paper_trading_orders
        WHERE user_id = ? AND client_order_id = ?
    `).get(userId, clientOrderId);
}

// Create one paper-trading account per user.
router.post("/account", (req, res) => {
    const requestedCapital = req.body?.startingCapital ?? DEFAULT_CAPITAL;

    if (!validCapital(requestedCapital)) {
        return res.status(400).json({
            error: "Starting capital must be between 1000 and 1000000000."
        });
    }

    const existing = getAccount(req.session.userId);

    if (existing) {
        return res.status(409).json({
            error: "A paper-trading account already exists.",
            account: publicAccount(existing)
        });
    }

    try {
        db.prepare(`
            INSERT INTO paper_trading_accounts
                (user_id, starting_capital, cash_balance)
            VALUES (?, ?, ?)
        `).run(
            req.session.userId,
            requestedCapital,
            requestedCapital
        );

        return res.status(201).json({
            message: "Paper-trading account created.",
            account: publicAccount(getAccount(req.session.userId))
        });
    } catch (error) {
        if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
            return res.status(409).json({
                error: "A paper-trading account already exists."
            });
        }

        console.error("[paper-trading] Account creation failed:", error);
        return res.status(500).json({
            error: "Could not create paper-trading account."
        });
    }
});

// Return the signed-in user's account.
router.get("/account", (req, res) => {
    const account = getAccount(req.session.userId);

    if (!account) {
        return res.status(404).json({
            error: "Create a paper-trading account first."
        });
    }

    res.json({ account: publicAccount(account) });
});

// Return open positions for the signed-in user.
router.get("/positions", (req, res) => {
    const positions = db.prepare(`
        SELECT symbol, quantity, average_price, realized_pnl, updated_at
        FROM paper_trading_positions
        WHERE user_id = ?
        ORDER BY symbol ASC
    `).all(req.session.userId);

    res.json({ positions });
});

// Return a live valuation of the signed-in user's paper portfolio.
router.get("/portfolio", async (req, res) => {
    const userId = req.session.userId;
    const account = getAccount(userId);

    if (!account) {
        return res.status(404).json({
            error: "Create a paper-trading account first."
        });
    }

    const positions = db.prepare(`
        SELECT symbol, quantity, average_price, updated_at
        FROM paper_trading_positions
        WHERE user_id = ?
        ORDER BY symbol ASC
    `).all(userId);

    try {
        const quotedPositions = await Promise.all(
            positions.map(async (position) => {
                const quote = await getFinnhubQuote(position.symbol);
                const marketValue = roundMoney(
                    position.quantity * quote.price
                );
                const costBasis = roundMoney(
                    position.quantity * position.average_price
                );

                return {
                    symbol: position.symbol,
                    quantity: position.quantity,
                    averagePrice: position.average_price,
                    currentPrice: quote.price,
                    marketValue,
                    costBasis,
                    unrealizedPnl: roundMoney(marketValue - costBasis),
                    unrealizedPnlPercent: costBasis > 0
                        ? roundMoney(
                            ((marketValue - costBasis) / costBasis) * 100
                        )
                        : null,
                    quoteTimestamp: quote.timestamp,
                    updatedAt: position.updated_at
                };
            })
        );

        const cashBalance = roundMoney(account.cash_balance);
        const startingCapital = roundMoney(account.starting_capital);

        const totalMarketValue = roundMoney(
            quotedPositions.reduce(
                (total, position) => total + position.marketValue,
                0
            )
        );

        const totalCostBasis = roundMoney(
            quotedPositions.reduce(
                (total, position) => total + position.costBasis,
                0
            )
        );

        const unrealizedPnl = roundMoney(
            quotedPositions.reduce(
                (total, position) => total + position.unrealizedPnl,
                0
            )
        );

        const realizedResult = db.prepare(`
            SELECT COALESCE(SUM(realized_pnl), 0) AS realized_pnl
            FROM paper_trading_transactions
            WHERE user_id = ?
        `).get(userId);

        const realizedPnl = roundMoney(realizedResult.realized_pnl);
        const totalEquity = roundMoney(cashBalance + totalMarketValue);
        const totalPnl = roundMoney(totalEquity - startingCapital);

        return res.json({
            portfolio: {
                startingCapital,
                cashBalance,
                totalMarketValue,
                totalCostBasis,
                totalEquity,
                realizedPnl,
                unrealizedPnl,
                totalPnl,
                totalPnlPercent: startingCapital > 0
                    ? roundMoney((totalPnl / startingCapital) * 100)
                    : null,
                positionCount: quotedPositions.length,
                positions: quotedPositions
            }
        });
    } catch (error) {
        console.error("[paper-trading] Portfolio valuation failed:", error);

        return res.status(error.status || 502).json({
            error: "Portfolio valuation is unavailable because one or more market quotes could not be retrieved."
        });
    }
});
// Return recent orders.
router.get("/orders", (req, res) => {
    const orders = db.prepare(`
        SELECT id, client_order_id, symbol, side, quantity,
               execution_price, total_value, quote_timestamp,
               status, created_at
        FROM paper_trading_orders
        WHERE user_id = ?
        ORDER BY id DESC
        LIMIT 100
    `).all(req.session.userId);

    res.json({ orders });
});

// Return immutable execution history.
router.get("/transactions", (req, res) => {
    const transactions = db.prepare(`
        SELECT id, order_id, symbol, side, quantity,
               execution_price, total_value, realized_pnl, created_at
        FROM paper_trading_transactions
        WHERE user_id = ?
        ORDER BY id DESC
        LIMIT 100
    `).all(req.session.userId);

    res.json({ transactions });
});

// Execute a simulated order using a server-fetched market quote.
router.post("/orders", async (req, res) => {
    const userId = req.session.userId;
    const body = req.body;

    if (!body || typeof body !== "object" || Array.isArray(body)) {
        return res.status(400).json({ error: "Invalid order request." });
    }

    const symbol = typeof body.symbol === "string"
        ? body.symbol.trim().toUpperCase()
        : "";

    const side = typeof body.side === "string"
        ? body.side.trim().toUpperCase()
        : "";

    const quantity = body.quantity;

    if (!SYMBOL_PATTERN.test(symbol)) {
        return res.status(400).json({ error: "Invalid stock symbol." });
    }

    if (side !== "BUY" && side !== "SELL") {
        return res.status(400).json({
            error: "Order side must be BUY or SELL."
        });
    }

    if (
        typeof quantity !== "number" ||
        !Number.isFinite(quantity) ||
        quantity <= 0 ||
        quantity > MAX_ORDER_QUANTITY
    ) {
        return res.status(400).json({
            error: "Quantity must be a positive number no greater than 1000000."
        });
    }

    const clientOrderId =
        typeof body.clientOrderId === "string"
            ? body.clientOrderId.trim()
            : "";

    if (clientOrderId.length < 8 || clientOrderId.length > 100) {
        return res.status(400).json({
            error: "A clientOrderId between 8 and 100 characters is required."
        });
    }

    const account = getAccount(userId);

    if (!account) {
        return res.status(409).json({
            error: "Create a paper-trading account before placing orders."
        });
    }

    // Idempotency: a retry with the same client ID cannot execute twice.
    const previousOrder = getOrder(userId, clientOrderId);

    if (previousOrder) {
        return res.json({
            message: "This order was already processed.",
            order: previousOrder,
            duplicate: true
        });
    }

    let quote;

    try {
        quote = await getFinnhubQuote(symbol);
    } catch (error) {
        return res.status(error.status || 502).json({
            error: error.message || "Could not obtain a market quote."
        });
    }

    const executionPrice = quote.price;
    const totalValue = roundMoney(executionPrice * quantity);

    if (
        !Number.isFinite(executionPrice) ||
        executionPrice <= 0 ||
        !Number.isFinite(totalValue) ||
        totalValue <= 0
    ) {
        return res.status(502).json({
            error: "The market quote cannot be used for execution."
        });
    }

    try {
        const executeOrder = db.transaction(() => {
            const duplicate = getOrder(userId, clientOrderId);

            if (duplicate) {
                return { duplicate: true, order: duplicate };
            }

            const currentAccount = getAccount(userId);

            if (!currentAccount) {
                throw Object.assign(
                    new Error("Paper-trading account not found."),
                    { status: 404 }
                );
            }

            const existingPosition = db.prepare(`
                SELECT *
                FROM paper_trading_positions
                WHERE user_id = ? AND symbol = ?
            `).get(userId, symbol);

            let realizedPnl = 0;

            if (side === "BUY") {
                if (currentAccount.cash_balance < totalValue) {
                    throw Object.assign(
                        new Error("Insufficient simulated cash balance."),
                        { status: 400 }
                    );
                }

                const oldQuantity = existingPosition?.quantity || 0;
                const oldCost = oldQuantity *
                    (existingPosition?.average_price || 0);

                const newQuantity = oldQuantity + quantity;
                const newAveragePrice =
                    (oldCost + totalValue) / newQuantity;

                db.prepare(`
                    UPDATE paper_trading_accounts
                    SET cash_balance = ?, updated_at = strftime(
                        '%Y-%m-%dT%H:%M:%fZ', 'now'
                    )
                    WHERE user_id = ?
                `).run(
                    roundMoney(currentAccount.cash_balance - totalValue),
                    userId
                );

                db.prepare(`
                    INSERT INTO paper_trading_positions
                        (user_id, symbol, quantity, average_price)
                    VALUES (?, ?, ?, ?)
                    ON CONFLICT(user_id, symbol) DO UPDATE SET
                        quantity = excluded.quantity,
                        average_price = excluded.average_price,
                        updated_at = strftime(
                            '%Y-%m-%dT%H:%M:%fZ', 'now'
                        )
                `).run(userId, symbol, newQuantity, newAveragePrice);
            } else {
                if (!existingPosition ||
                    existingPosition.quantity + 1e-10 < quantity) {
                    throw Object.assign(
                        new Error("You cannot sell more shares than you own."),
                        { status: 400 }
                    );
                }

                realizedPnl = roundMoney(
                    (executionPrice - existingPosition.average_price) *
                    quantity
                );

                const remainingQuantity =
                    existingPosition.quantity - quantity;

                db.prepare(`
                    UPDATE paper_trading_accounts
                    SET cash_balance = ?, updated_at = strftime(
                        '%Y-%m-%dT%H:%M:%fZ', 'now'
                    )
                    WHERE user_id = ?
                `).run(
                    roundMoney(currentAccount.cash_balance + totalValue),
                    userId
                );

                if (remainingQuantity <= 1e-10) {
                    db.prepare(`
                        DELETE FROM paper_trading_positions
                        WHERE user_id = ? AND symbol = ?
                    `).run(userId, symbol);
                } else {
                    db.prepare(`
                        UPDATE paper_trading_positions
                        SET quantity = ?,
                            realized_pnl = realized_pnl + ?,
                            updated_at = strftime(
                                '%Y-%m-%dT%H:%M:%fZ', 'now'
                            )
                        WHERE user_id = ? AND symbol = ?
                    `).run(
                        remainingQuantity,
                        realizedPnl,
                        userId,
                        symbol
                    );
                }
            }

            const orderResult = db.prepare(`
                INSERT INTO paper_trading_orders (
                    user_id, client_order_id, symbol, side,
                    quantity, execution_price, total_value,
                    quote_timestamp
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
                userId,
                clientOrderId,
                symbol,
                side,
                quantity,
                executionPrice,
                totalValue,
                quote.timestamp
            );

            const orderId = Number(orderResult.lastInsertRowid);

            db.prepare(`
                INSERT INTO paper_trading_transactions (
                    user_id, order_id, symbol, side, quantity,
                    execution_price, total_value, realized_pnl
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
                userId,
                orderId,
                symbol,
                side,
                quantity,
                executionPrice,
                totalValue,
                realizedPnl
            );

            const order = db.prepare(`
                SELECT *
                FROM paper_trading_orders
                WHERE id = ? AND user_id = ?
            `).get(orderId, userId);

            return { duplicate: false, order, realizedPnl };
        });

        const result = executeOrder();

        return res.status(result.duplicate ? 200 : 201).json({
            message: result.duplicate
                ? "This order was already processed."
                : "Paper order executed successfully.",
            order: result.order,
            realizedPnl: result.realizedPnl ?? undefined,
            duplicate: result.duplicate
        });
    } catch (error) {
        if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
            const duplicate = getOrder(userId, clientOrderId);

            if (duplicate) {
                return res.json({
                    message: "This order was already processed.",
                    order: duplicate,
                    duplicate: true
                });
            }
        }

        if (error.status) {
            return res.status(error.status).json({ error: error.message });
        }

        console.error("[paper-trading] Order execution failed:", error);
        return res.status(500).json({
            error: "Paper order could not be completed."
        });
    }
});

export default router;
