import db from "../db.js";

export function requireAuth(req, res, next) {
    const userId = req.session?.userId;

    if (!Number.isSafeInteger(userId) || userId <= 0) {
        return res.status(401).json({
            error: "Please log in first."
        });
    }

    const user = db.prepare(`
        SELECT id, username, is_suspended
        FROM users
        WHERE id = ?
    `).get(userId);

    if (!user) {
        return res.status(401).json({
            error: "Your session is invalid. Please log in again."
        });
    }

    if (user.is_suspended) {
        return res.status(403).json({
            error: "Your account is suspended."
        });
    }

    req.user = user;
    next();
}
