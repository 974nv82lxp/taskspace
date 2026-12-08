import test from "node:test";
import assert from "node:assert/strict";

import {
    calculateBollingerBands
} from "../public/bollinger-bands.js";

test("calculates the middle, upper and lower Bollinger Bands", () => {
    const result = calculateBollingerBands([10, 20, 30], 3, 2);

    assert.equal(result.length, 1);
    assert.equal(result[0].index, 2);
    assert.equal(result[0].middle, 20);
    assert.ok(Math.abs(result[0].upper - 36.32993161855452) < 1e-10);
    assert.ok(Math.abs(result[0].lower - 3.67006838144548) < 1e-10);
});

test("returns one band for every complete valid rolling window", () => {
    const result = calculateBollingerBands([10, 10, 10, 10], 2);

    assert.equal(result.length, 3);
    assert.deepEqual(
        result.map((band) => band.index),
        [1, 2, 3]
    );

    for (const band of result) {
        assert.equal(band.middle, 10);
        assert.equal(band.upper, 10);
        assert.equal(band.lower, 10);
    }
});

test("does not calculate bands when history is insufficient", () => {
    assert.deepEqual(calculateBollingerBands([10, 20], 3), []);
});

test("skips windows containing invalid numeric values", () => {
    const result = calculateBollingerBands(
        [10, 20, NaN, 40, 50, 60],
        2
    );

    assert.deepEqual(
        result.map((band) => band.index),
        [1, 4, 5]
    );
});

test("rejects invalid periods and standard-deviation multipliers", () => {
    assert.deepEqual(calculateBollingerBands([10, 20], 1), []);
    assert.deepEqual(calculateBollingerBands([10, 20], 2.5), []);
    assert.deepEqual(calculateBollingerBands([10, 20], 2, -1), []);
    assert.deepEqual(calculateBollingerBands([10, 20], 2, Infinity), []);
});

test("supports a custom standard-deviation multiplier", () => {
    const result = calculateBollingerBands([10, 20, 30], 3, 1);

    assert.equal(result.length, 1);
    assert.ok(Math.abs(result[0].upper - 28.16496580927726) < 1e-10);
    assert.ok(Math.abs(result[0].lower - 11.83503419072274) < 1e-10);
});
