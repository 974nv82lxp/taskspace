import test from "node:test";
import assert from "node:assert/strict";

import {
    getMarketConnectionStatus
} from "../public/market-connection.js";

const NOW = 1_000_000;

function createMonitor(overrides = {}) {
    return {
        quote: { updatedAt: NOW, failures: 0 },
        daily: { updatedAt: NOW, failures: 0 },
        intraday: { updatedAt: NOW, failures: 0 },
        ...overrides
    };
}

test("all three healthy feeds produce Connected", () => {
    const result = getMarketConnectionStatus(createMonitor(), NOW);

    assert.deepEqual(result, {
        label: "Connected",
        state: "connected"
    });
});

test("one delayed feed produces Delayed", () => {
    const monitor = createMonitor({
        quote: { updatedAt: NOW, failures: 1 }
    });

    const result = getMarketConnectionStatus(monitor, NOW);

    assert.deepEqual(result, {
        label: "Delayed",
        state: "delayed"
    });
});

test("one unavailable feed while others are healthy produces Degraded", () => {
    const monitor = createMonitor({
        quote: { updatedAt: NOW, failures: 3 }
    });

    const result = getMarketConnectionStatus(monitor, NOW);

    assert.deepEqual(result, {
        label: "Degraded",
        state: "degraded"
    });
});

test("all three unavailable feeds produce Disconnected", () => {
    const monitor = createMonitor({
        quote: { updatedAt: NOW, failures: 3 },
        daily: { updatedAt: NOW, failures: 3 },
        intraday: { updatedAt: NOW, failures: 3 }
    });

    const result = getMarketConnectionStatus(monitor, NOW);

    assert.deepEqual(result, {
        label: "Disconnected",
        state: "disconnected"
    });
});

test("no successful connection yet produces Connection error when requests failed", () => {
    const monitor = {
        quote: { updatedAt: 0, failures: 1 },
        daily: { updatedAt: 0, failures: 0 },
        intraday: { updatedAt: 0, failures: 0 }
    };

    const result = getMarketConnectionStatus(monitor, NOW);

    assert.deepEqual(result, {
        label: "Connection error",
        state: "error"
    });
});

test("a successful request after failures restores Connected status", () => {
    const monitor = createMonitor({
        quote: { updatedAt: NOW, failures: 3 }
    });

    const failedResult = getMarketConnectionStatus(monitor, NOW);

    assert.equal(failedResult.state, "degraded");

    monitor.quote = { updatedAt: NOW + 1000, failures: 0 };

    const recoveredResult = getMarketConnectionStatus(monitor, NOW + 1000);

    assert.deepEqual(recoveredResult, {
        label: "Connected",
        state: "connected"
    });
});

test("daily interval ignores an unavailable intraday feed", () => {
    const monitor = createMonitor({
        intraday: { updatedAt: NOW, failures: 3 }
    });

    const result = getMarketConnectionStatus(monitor, NOW, "1d");

    assert.deepEqual(result, {
        label: "Connected",
        state: "connected"
    });
});

test("intraday interval ignores an unavailable daily feed", () => {
    const monitor = createMonitor({
        daily: { updatedAt: NOW, failures: 3 }
    });

    const result = getMarketConnectionStatus(monitor, NOW, "5m");

    assert.deepEqual(result, {
        label: "Connected",
        state: "connected"
    });
});

test("daily interval becomes Degraded when a required feed is unavailable", () => {
    const monitor = createMonitor({
        daily: { updatedAt: NOW, failures: 3 }
    });

    const result = getMarketConnectionStatus(monitor, NOW, "1d");

    assert.deepEqual(result, {
        label: "Degraded",
        state: "degraded"
    });
});

test("intraday interval becomes Degraded when intraday candles are unavailable", () => {
    const monitor = createMonitor({
        intraday: { updatedAt: NOW, failures: 3 }
    });

    const result = getMarketConnectionStatus(monitor, NOW, "15m");

    assert.deepEqual(result, {
        label: "Degraded",
        state: "degraded"
    });
});

test("daily interval ignores an unavailable intraday feed", () => {
    const monitor = createMonitor({
        intraday: { updatedAt: NOW, failures: 3 }
    });

    const result = getMarketConnectionStatus(monitor, NOW, "1d");

    assert.deepEqual(result, {
        label: "Connected",
        state: "connected"
    });
});

test("intraday interval ignores an unavailable daily feed", () => {
    const monitor = createMonitor({
        daily: { updatedAt: NOW, failures: 3 }
    });

    const result = getMarketConnectionStatus(monitor, NOW, "5m");

    assert.deepEqual(result, {
        label: "Connected",
        state: "connected"
    });
});

test("daily interval becomes Degraded when a required feed is unavailable", () => {
    const monitor = createMonitor({
        daily: { updatedAt: NOW, failures: 3 }
    });

    const result = getMarketConnectionStatus(monitor, NOW, "1d");

    assert.deepEqual(result, {
        label: "Degraded",
        state: "degraded"
    });
});

test("intraday interval becomes Degraded when intraday candles are unavailable", () => {
    const monitor = createMonitor({
        intraday: { updatedAt: NOW, failures: 3 }
    });

    const result = getMarketConnectionStatus(monitor, NOW, "15m");

    assert.deepEqual(result, {
        label: "Degraded",
        state: "degraded"
    });
});
