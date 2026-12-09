import test from "node:test";
import assert from "node:assert/strict";
import { buildCalculatedDeviceReadings, calculateTransformerRatio, calculateTransformerLoad, buildTransformerLoadReadings, evaluateMetricValues, evaluateTransformerSensor, getTransformerSensorDisplayValue, mergeCollectedReadings } from "../js/domain/report-calculations.mjs";
import { METRIC_TOLERANCES } from "../js/config/report-config.mjs";

test("default power factor threshold accepts 0.85 and rejects lower values", () => {
  assert.equal(evaluateMetricValues({ POWER_FACTOR: 0.85 }, "POWER_FACTOR", METRIC_TOLERANCES.POWER_FACTOR).pass, true);
  assert.equal(evaluateMetricValues({ POWER_FACTOR: 0.849 }, "POWER_FACTOR", METRIC_TOLERANCES.POWER_FACTOR).pass, false);
});

test("shows the sensor maximum only when it reaches an upper threshold", () => {
  assert.equal(getTransformerSensorDisplayValue({ TX_TEMPERATURE: 45, TX_TEMPERATURE_Max: 69, TxTemperatureUnit: "C" }, "TX_TEMPERATURE"), 45);
  assert.equal(getTransformerSensorDisplayValue({ TX_TEMPERATURE: 45, TX_TEMPERATURE_Max: 70, TxTemperatureUnit: "C" }, "TX_TEMPERATURE"), 70);
  assert.equal(getTransformerSensorDisplayValue({ TX_PRESSURE: 50, TX_PRESSURE_Max: 250, TxPressureUnit: "mbar" }, "TX_PRESSURE"), 250);
  assert.equal(getTransformerSensorDisplayValue({ TX_PRESSURE: 50, TX_PRESSURE_Max: 250, TxPressureUnit: "unknown" }, "TX_PRESSURE"), 50);
});

test("uses power factor lower limit and sensor alert and critical boundaries", () => {
  const tolerance = { min: 0.95, max: 1 };
  assert.equal(evaluateMetricValues({ POWER_FACTOR: 0.95 }, "POWER_FACTOR", tolerance).pass, true);
  assert.equal(evaluateMetricValues({ POWER_FACTOR: 1.01 }, "POWER_FACTOR", tolerance).pass, true);
  assert.equal(evaluateMetricValues({ POWER_FACTOR: 0.95, POWER_FACTOR_Min: 0.949 }, "POWER_FACTOR", tolerance).pass, false);
  for (const [value, pass, warning] of [[199, true, false], [200, true, true], [249, true, true], [250, false, false]]) {
    const result = evaluateTransformerSensor({ TX_PRESSURE: value, TxPressureUnit: "mbar" }, "TX_PRESSURE");
    assert.equal(result.pass, pass); assert.equal(result.warning, warning);
  }
  assert.equal(evaluateTransformerSensor({ TX_PRESSURE: 0.21, TxPressureUnit: "bar" }, "TX_PRESSURE").warning, true);
  assert.equal(evaluateTransformerSensor({ TX_PRESSURE: 300, TxPressureUnit: "unknown" }, "TX_PRESSURE").available, false);
  for (const [value, pass, warning] of [[69, true, false], [70, true, true], [89, true, true], [90, false, false]]) {
    const result = evaluateTransformerSensor({ TX_TEMPERATURE: 50, TX_TEMPERATURE_Max: value, TxTemperatureUnit: "°C" }, "TX_TEMPERATURE");
    assert.equal(result.pass, pass); assert.equal(result.warning, warning);
  }
});

test("calculates load from mapped LV apparent power and a rated kVA", () => {
  const row = { POWER_APPARENT_SUM: 800000, POWER_APPARENT_SUM_Min: 400000, POWER_APPARENT_SUM_Max: 1100000, PowerApparentSumUnit: "VA" };
  assert.deepEqual(calculateTransformerLoad(row, 1000), { LOAD_PERCENT: "80", LOAD_PERCENT_Min: "40", LOAD_PERCENT_Max: "110" });
  assert.deepEqual(calculateTransformerLoad({ ...row, PowerApparentSumUnit: "unknown" }, 1000), {});
  assert.deepEqual(calculateTransformerLoad(row, null), {});
  const date = "2026-12-01T00:00:00Z";
  const readings = [{ deviceId: "ht", capturedAt: date, metrics: { V1: 1 } }, { deviceId: "lv", capturedAt: date, metrics: row }];
  assert.equal(buildTransformerLoadReadings(readings, ["ht"], [{ htDeviceId: "ht", lvDeviceId: "lv", ratedKva: 1000 }])[0].metrics.LOAD_PERCENT, "80");
  assert.deepEqual(buildTransformerLoadReadings(readings, ["ht"], [{ htDeviceId: "ht", lvDeviceId: "lv" }]), []);
});

test("uses individual LV load and combined HV load only with complete inputs", () => {
  const capturedAt = "2026-12-01T00:00:00Z";
  const mappings = [{ htDeviceId: "ht", lvDeviceId: "lv1", ratedKva: 1000 }, { htDeviceId: "ht", lvDeviceId: "lv2", ratedKva: 500 }];
  const readings = [
    { deviceId: "ht", capturedAt, metrics: { V1: 11000 } },
    { deviceId: "lv1", capturedAt, metrics: { POWER_APPARENT_SUM: 800, POWER_APPARENT_SUM_Max: 900, PowerApparentSumUnit: "kVA" } },
    { deviceId: "lv2", capturedAt, metrics: { POWER_APPARENT_SUM: 200000, POWER_APPARENT_SUM_Max: 300000, PowerApparentSumUnit: "VA" } },
  ];
  const result = buildTransformerLoadReadings(readings, ["ht", "lv1", "lv2"], mappings);
  assert.equal(result.find((item) => item.deviceId === "ht").metrics.LOAD_PERCENT, "66.6666666667");
  assert.equal(result.find((item) => item.deviceId === "ht").metrics.LOAD_PERCENT_Max, undefined);
  assert.equal(result.find((item) => item.deviceId === "lv1").metrics.LOAD_PERCENT, "80");
  assert.equal(result.find((item) => item.deviceId === "lv2").metrics.LOAD_PERCENT, "40");
  assert.deepEqual(buildTransformerLoadReadings(readings.slice(0, 2), ["ht"], mappings), []);
  assert.deepEqual(buildTransformerLoadReadings(readings, ["ht"], [mappings[0], { ...mappings[1], ratedKva: null }]), []);
  const calculated = buildCalculatedDeviceReadings(readings, { selectedDeviceIds: ["ht", "lv1", "lv2"], transformerMappings: mappings });
  assert.equal(calculated.find((item) => item.deviceId === "ht").metrics.LOAD_PERCENT, "66.6666666667");
  assert.equal(calculated.find((item) => item.deviceId === "lv2").metrics.LOAD_PERCENT, "40");
});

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
