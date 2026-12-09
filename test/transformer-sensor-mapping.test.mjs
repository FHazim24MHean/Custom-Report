import test from "node:test";
import assert from "node:assert/strict";
import { planTransformerSensorMappings, mergeTransformerSensorRows } from "../js/domain/transformer-sensor-mapping.mjs";

test("uses only explicitly configured sensors for selected transformers", () => {
  const configured = [
    { deviceId: "tx1", pressureDeviceId: "s1", temperatureDeviceId: "s1" },
    { deviceId: "tx2", pressureDeviceId: "s2p", temperatureDeviceId: "s2t" },
    { deviceId: "other", pressureDeviceId: "not-selected" },
  ];
  const plan = planTransformerSensorMappings(configured, ["tx1", "tx2", "tx10"]);
  assert.deepEqual(plan.mappings, [
    { deviceId: "tx1", sensorId: "s1", metric: "pressure" },
    { deviceId: "tx1", sensorId: "s1", metric: "temperature" },
    { deviceId: "tx2", sensorId: "s2p", metric: "pressure" },
    { deviceId: "tx2", sensorId: "s2t", metric: "temperature" },
  ]);
  assert.deepEqual(plan.ambiguous, []);
});

test("merges explicitly mapped readings only from the same date", () => {
  const plan = planTransformerSensorMappings([{ deviceId: "tx", temperatureDeviceId: "temp" }], ["tx"]);
  const targets = [{ deviceId: "tx", rows: [{ _capturedAt: "2026-12-01 00:00:00" }, { _capturedAt: "2026-12-02 00:00:00" }] }];
  const sources = [{ deviceId: "temp", rows: [{ _capturedAt: "2026-12-01 00:00:00", TX_TEMPERATURE: "42", TxTemperatureUnit: "C" }] }];
  mergeTransformerSensorRows(targets, sources, plan.mappings);
  assert.equal(targets[0].rows[0].TX_TEMPERATURE, "42");
  assert.equal(targets[0].rows[1].TX_TEMPERATURE, undefined);
  assert.equal(targets[0].rows[0].TX_PRESSURE, undefined);
});
