import express from "express";
import db from "./db.js";

const router = express.Router();

function requireAuth(req, res, next) {
    if (!req.session?.userId) {
        return res.status(401).json({
            error: "Please log in to access trading signals."
        });
    }

    next();
}

function parseJson(value, fallback) {
    try {
        return JSON.parse(value);
    } catch {
        return fallback;
    }
}

function publicSignal(row) {
    return {
        symbol: row.symbol,
        signal: row.signal,
        score: row.score,
        price: row.price,
        indicators: parseJson(row.indicators_json, {}),
        reasons: parseJson(row.reasons_json, []),
        updatedAt: row.updated_at
    };
}

function publicEvent(row) {
    return {
        id: row.id,
        symbol: row.symbol,
        previousSignal: row.previous_signal,
        signal: row.signal,
        score: row.score,
        price: row.price,
        createdAt: row.created_at
    };
}

router.use(requireAuth);

// Latest signal states belonging only to the signed-in user.
router.get("/", (req, res) => {
    const rows = db.prepare(`
        SELECT
            symbol,
            signal,
            score,
            price,
            indicators_json,
            reasons_json,
            updated_at
        FROM trading_signal_states
        WHERE user_id = ?
        ORDER BY updated_at DESC, symbol ASC
    `).all(req.session.userId);

    res.json({
        signals: rows.map(publicSignal)
    });
});

// Latest event ID for this user, used to initialize the browser cursor.
router.get("/events/latest-id", (req, res) => {
    const row = db.prepare(`
        SELECT COALESCE(MAX(id), 0) AS latest_id
        FROM trading_signal_events
        WHERE user_id = ?
    `).get(req.session.userId);

    res.json({
        latestId: Number(row.latest_id)
    });
});

// Return only this user's events newer than the supplied cursor.
router.get("/events", (req, res) => {
    let afterId = 0;
    let limit = 50;

    if (req.query.after_id !== undefined) {
        const raw = req.query.after_id;

        if (
            typeof raw !== "string" ||
            !/^(0|[1-9]\d*)$/.test(raw)
        ) {
            return res.status(400).json({
                error: "after_id must be a non-negative whole number."
            });
        }

        afterId = Number(raw);

        if (!Number.isSafeInteger(afterId)) {
            return res.status(400).json({
                error: "after_id is outside the supported range."
            });
        }
    }

    if (req.query.limit !== undefined) {
        const raw = req.query.limit;

        if (
            typeof raw !== "string" ||
            !/^[1-9]\d*$/.test(raw)
        ) {
            return res.status(400).json({
                error: "limit must be a whole number between 1 and 100."
            });
        }

        limit = Number(raw);

        if (!Number.isSafeInteger(limit) || limit > 100) {
            return res.status(400).json({
                error: "limit must be a whole number between 1 and 100."
            });
        }
    }

    const rows = db.prepare(`
        SELECT
            id,
            symbol,
            previous_signal,
            signal,
            score,
            price,
            created_at
        FROM trading_signal_events
        WHERE user_id = ? AND id > ?
        ORDER BY id ASC
        LIMIT ?
    `).all(req.session.userId, afterId, limit);

    res.json({
        events: rows.map(publicEvent)
    });
});


// Return the most recent events for the signed-in user, newest first.
router.get("/events/recent", (req, res) => {
    let limit = 20;

    if (req.query.limit !== undefined) {
        const raw = req.query.limit;

        if (
            typeof raw !== "string" ||
            !/^[1-9]\d*$/.test(raw)
        ) {
            return res.status(400).json({
                error: "limit must be a whole number between 1 and 100."
            });
        }

        limit = Number(raw);

        if (!Number.isSafeInteger(limit) || limit > 100) {
            return res.status(400).json({
                error: "limit must be a whole number between 1 and 100."
            });
        }
    }

    const rows = db.prepare(`
        SELECT
            id,
            symbol,
            previous_signal,
            signal,
            score,
            price,
            created_at
        FROM trading_signal_events
        WHERE user_id = ?
        ORDER BY id DESC
        LIMIT ?
    `).all(req.session.userId, limit);

    res.json({
        events: rows.map(publicEvent)
    });
});
export default router;