import test from "node:test";
import assert from "node:assert/strict";

import {
  buildDerivedNominalMetrics,
  calculateAverageFromMetricKeys,
  calculatePercentUnbalanceFromMetricKeys,
  deriveRatioMetric,
  describeVoltageChannels,
  evaluateUpperLimit,
  evaluateVoltageChannelsAgainstAverage,
  evaluateVoltageAgainstTolerance,
  getLineVoltageDisplayValue,
  pressureToMillibar,
  formatVoltageBreachValues,
  isValueWithinToleranceWarningBand,
  normalizeMetricKey,
  parseNumericValue,
} from "../js/domain/report-math.mjs";

test("parses GridVis numeric strings and normalizes metric names", () => {
  assert.equal(parseNumericValue("415.25 V"), 415.25);
  assert.equal(parseNumericValue("-1.5%"), -1.5);
  assert.ok(Number.isNaN(parseNumericValue("N/A")));
  assert.equal(normalizeMetricKey("Voltage, V2"), "V2");
  assert.equal(normalizeMetricKey("Current3"), "A3");
});

test("calculates the displayed three-phase average", () => {
  const average = calculateAverageFromMetricKeys(
    { V1: 410, V2: 415, V3: 420 },
    ["V1", "V2", "V3"]
  );
  assert.equal(average, 415);
});

test("describes available voltage channels without inferring system phase", () => {
  assert.equal(describeVoltageChannels({ V1: 230 }), "1 phase channel");
  assert.equal(describeVoltageChannels({ V1: 11000, V2: 10900, V3: 11100, V_BASIS: "line-line" }), "3 line-to-line channels");
  assert.equal(describeVoltageChannels({ V1: 230, V2: 0, V3: 235 }), "2 phase channels");
  assert.equal(describeVoltageChannels({}), "");
});

test("uses direct line voltage or estimates it only from three phase channels", () => {
  const estimated = getLineVoltageDisplayValue({ V1: 6340, V2: 6340, V3: 6340, V_BASIS: "phase", VUnit: "V" });
  assert.equal(estimated.estimated, true);
  assert.ok(Math.abs(estimated.value - 6340 * Math.sqrt(3)) < 1e-9);
  assert.deepEqual(getLineVoltageDisplayValue({ V1: 11, V2: 11, V3: 11, V_BASIS: "line-line", VUnit: "kV" }), { value: 11000, estimated: false });
  assert.ok(Number.isNaN(getLineVoltageDisplayValue({ V1: 6340, V2: 6340, V_BASIS: "phase" }).value));
  assert.ok(Number.isNaN(getLineVoltageDisplayValue({ V1: 6340, V2: 6340, V3: 6340 }).value));
});

test("converts known pressure units without assuming unknown units", () => {
  assert.equal(pressureToMillibar(0.00123, "BAR"), 1.23);
  assert.equal(pressureToMillibar(5, "mbar"), 5);
  assert.equal(pressureToMillibar(5, ""), null);
  assert.equal(pressureToMillibar("", "bar"), null);
});

test("shows breached channel extrema rather than an average", () => {
  assert.equal(formatVoltageBreachValues([{ bound: "Min", channel: "L1", value: "360V" }, { bound: "Max", channel: "L2", value: "450V" }]), "Min L1: 360V | Max L2: 450V");
});

test("checks voltage channels and available extrema against nominal limits", () => {
  const limits = { min: 10450, max: 11550 };
  const row = { V1: 11000, V2: 11000, V3: 11000, V1_Min: 10450, V2_Max: 11550, VUnit: "V", V_BASIS: "line-line" };
  assert.equal(evaluateVoltageAgainstTolerance(row, limits).pass, true);
  const failure = evaluateVoltageAgainstTolerance({ ...row, V1_Min: 10449 }, limits);
  assert.equal(failure.pass, false);
  assert.equal(failure.failures[0].bound, "Min");
  assert.equal(evaluateVoltageAgainstTolerance({ ...row, VUnit: "" }, limits).available, false);
  assert.equal(evaluateVoltageAgainstTolerance({ ...row, V3: "" }, limits).available, false);
  assert.equal(evaluateVoltageAgainstTolerance({ V1: 6340, V2: 6340, V3: 6340, VUnit: "V", V_BASIS: "phase" }, limits).pass, true);
});

test("checks each voltage channel against 90%-110% of the three-channel average", () => {
  const result = evaluateVoltageChannelsAgainstAverage({ V1: 350, V2: 400, V3: 450 });
  assert.equal(result.available, true);
  assert.equal(result.average, 400);
  assert.equal(result.min, 360);
  assert.ok(Math.abs(result.max - 440) < 1e-9);
  assert.deepEqual(result.channels.map((channel) => channel.pass), [false, true, false]);
  assert.deepEqual(
    evaluateVoltageChannelsAgainstAverage({ V1: 400, V2: 400 }).available,
    false
  );
});

test("calculates phase unbalance as maximum deviation from phase average", () => {
  const unbalance = calculatePercentUnbalanceFromMetricKeys(
    { V1: 400, V2: 410, V3: 420 },
    ["V1", "V2", "V3"]
  );
  assert.equal(Number(unbalance.toFixed(4)), 2.439);
});

test("uses conservative bounds when deriving power factor", () => {
  const result = deriveRatioMetric(
    {
      POWER_ACTIVE_SUM: 900,
      POWER_ACTIVE_SUM_Min: 800,
      POWER_ACTIVE_SUM_Max: 950,
      POWER_APPARENT_SUM: 1000,
      POWER_APPARENT_SUM_Min: 980,
      POWER_APPARENT_SUM_Max: 1050,
    },
    "POWER_ACTIVE_SUM",
    "POWER_APPARENT_SUM",
    { clampMin: 0, clampMax: 1.2 }
  );
  assert.deepEqual(result, { value: "0.90", min: "0.76", max: "0.97" });
});

test("builds averages, unbalance, and fallback power factor without replacing source data", () => {
  const derived = buildDerivedNominalMetrics({
    V1: 410,
    V2: 415,
    V3: 420,
    V_AVG: 999,
    A1: 90,
    A2: 100,
    A3: 110,
    POWER_ACTIVE_SUM: 900,
    POWER_APPARENT_SUM: 1000,
  });
  assert.equal(derived.V_AVG, undefined);
  assert.equal(derived.A_AVG, "100.00");
  assert.equal(derived.POWER_FACTOR, "0.90");
});

test("does not derive unbalance extrema from independent phase extrema", () => {
  const derived = buildDerivedNominalMetrics({
    V1: 100, V2: 100, V3: 100,
    V1_Min: 60, V2_Min: 95, V3_Min: 95,
    V1_Max: 150, V2_Max: 105, V3_Max: 105,
    A1: 10, A2: 10, A3: 10,
    A1_Max: 20, A2_Max: 10, A3_Max: 10,
  });
  assert.equal(derived.V_UNBALANCE, "0.00");
  assert.equal(derived.A_UNBALANCE, "0.00");
  assert.equal(derived.V_UNBALANCE_Min, undefined);
  assert.equal(derived.V_UNBALANCE_Max, undefined);
  assert.equal(derived.A_UNBALANCE_Max, undefined);
  assert.deepEqual(evaluateUpperLimit([derived.V_UNBALANCE, derived.V_UNBALANCE_Min, derived.V_UNBALANCE_Max], 2), { available: true, pass: true, warning: false });
  assert.equal(buildDerivedNominalMetrics({ V1: 100, V2: 100 }).V_UNBALANCE, undefined);
});

test("marks the outer 20 percent of a valid range as warning", () => {
  const tolerance = { min: 0, max: 100 };
  assert.equal(isValueWithinToleranceWarningBand(20, tolerance), true);
  assert.equal(isValueWithinToleranceWarningBand(50, tolerance), false);
  assert.equal(isValueWithinToleranceWarningBand(80, tolerance), true);
});

test("evaluates unbalance against an upper limit only", () => {
  assert.deepEqual(evaluateUpperLimit([0], 2), { available: true, pass: true, warning: false });
  assert.deepEqual(evaluateUpperLimit([1.49], 2), { available: true, pass: true, warning: false });
  assert.deepEqual(evaluateUpperLimit([1.5], 2), { available: true, pass: true, warning: true });
  assert.deepEqual(evaluateUpperLimit([2], 2), { available: true, pass: true, warning: true });
  assert.deepEqual(evaluateUpperLimit([0, 2.01], 2), { available: true, pass: false, warning: false });
  assert.deepEqual(evaluateUpperLimit([], 2), { available: false, pass: false, warning: false });
});
