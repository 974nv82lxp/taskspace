export function calculateBollingerBands(
    values,
    period = 20,
    standardDeviations = 2
) {
    if (
        !Array.isArray(values) ||
        !Number.isInteger(period) ||
        period < 2 ||
        !Number.isFinite(standardDeviations) ||
        standardDeviations < 0
    ) {
        return [];
    }

    const bands = [];

    for (let index = period - 1; index < values.length; index += 1) {
        const window = values.slice(index - period + 1, index + 1);

        if (!window.every(
            (value) => typeof value === "number" && Number.isFinite(value)
        )) {
            continue;
        }

        const middle = window.reduce((sum, value) => sum + value, 0) / period;

        const variance = window.reduce(
            (sum, value) => sum + (value - middle) ** 2,
            0
        ) / period;

        const standardDeviation = Math.sqrt(variance);
        const distance = standardDeviation * standardDeviations;

        bands.push({
            index,
            middle,
            upper: middle + distance,
            lower: middle - distance
        });
    }

    return bands;
}
