import test from "node:test";
import assert from "node:assert/strict";
import { buildCalculatedDeviceReadings, calculateTransformerRatio, evaluateMetricValues, mergeCollectedReadings } from "../js/domain/report-calculations.mjs";

test("shared transformer ratio uses available channels and rejects missing or zero LV", () => {
  assert.equal(calculateTransformerRatio({ V1: 11000, V2: 11000, V3: 11000 }, { V1: 400, V2: 400, V3: 400 }), "27.50");
  assert.equal(calculateTransformerRatio({ V1: 11000 }, { V1: 400 }), "27.50");
  assert.equal(calculateTransformerRatio({ V1: 11000 }, { V1: 0 }), "");
  assert.equal(calculateTransformerRatio({ V1: 11000 }, null), "");
});

test("classifies values, recorded extrema and upper-only unbalance", () => {
  const tolerance = { min: 0, max: 2 };
  assert.equal(evaluateMetricValues({ V_UNBALANCE: 0.16 }, "V_UNBALANCE", tolerance, { upperOnly: true }).pass, true);
  assert.equal(evaluateMetricValues({ V_UNBALANCE: 1.5 }, "V_UNBALANCE", tolerance, { upperOnly: true }).warning, true);
  assert.equal(evaluateMetricValues({ V_UNBALANCE: 2.01 }, "V_UNBALANCE", tolerance, { upperOnly: true }).failures[0].operator, ">");
  const fail = evaluateMetricValues({ POWER_FACTOR: 0.95, POWER_FACTOR_Min: 0.8 }, "POWER_FACTOR", { min: 0.9, max: 1 });
  assert.equal(fail.pass, false); assert.equal(fail.failures[0].bound, "Min");
  assert.equal(evaluateMetricValues({}, "POWER_FACTOR", { min: 0.9, max: 1 }).available, false);
});

test("merges server measurements and calculates only selected devices with same-day HT/LV pairs", () => {
  const readings = [
    { deviceId: "ht", capturedAt: "2026-12-01T16:00:00Z", metrics: { V1: 11000, V2: 11000, V3: 11000 } },
    { deviceId: "ht", capturedAt: "2026-12-01T16:00:00Z", metrics: { A1: 10, A2: 10, A3: 10 } },
    { deviceId: "lv", capturedAt: "2026-12-01T16:00:00Z", metrics: { V1: 400, V2: 400, V3: 400 } },
    { deviceId: "ht", capturedAt: "2026-12-02T16:00:00Z", metrics: { V1: 11000, V2: 11000, V3: 11000 } },
  ];
  assert.equal(mergeCollectedReadings(readings).get("ht").size, 2);
  const result = buildCalculatedDeviceReadings(readings, { selectedDeviceIds: ["ht"], transformerMappings: [{ htDeviceId: "ht", lvDeviceId: "lv" }], thresholdOverridesByDevice: { ht: { TRANSFORMATION_RATIO: { min: 25, max: 30 } } } });
  assert.equal(result.length, 2);
  assert.equal(result[0].metrics.TRANSFORMATION_RATIO, "27.50");
  assert.equal(result[0].metrics.V_UNBALANCE, "0.00");
  assert.equal(result[0].metrics.A_UNBALANCE, "0.00");
  assert.equal(result[0].compliance.TRANSFORMATION_RATIO.pass, true);
  assert.equal(result[1].metrics.TRANSFORMATION_RATIO, undefined);
  assert.equal(result[1].compliance.TRANSFORMATION_RATIO.available, false);
});
