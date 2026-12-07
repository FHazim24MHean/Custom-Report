import test from "node:test";
import assert from "node:assert/strict";

import {
  calculateRetainedVoltagePercent,
  collectFailedEventDevices,
  isPowerQualityEvent,
  normalizeGridVisEvents,
} from "../js/domain/gridvis-pq-events.mjs";

test("identifies failed event requests without treating empty results as failures", () => {
  const failures = collectFailedEventDevices([
    { status: "fulfilled", value: [] },
    { status: "rejected", reason: new Error("Timeout") },
    { status: "fulfilled", value: [{ eventType: "VoltageUnder" }] },
    { status: "rejected", reason: new Error("HTTP 500") },
  ], ["1", "2", "3", "4"]);
  assert.deepEqual(failures, [
    { deviceId: "2", message: "Timeout" },
    { deviceId: "4", message: "HTTP 500" },
  ]);
});

test("normalizes GridVis value-wrapped event payloads", () => {
  const readings = normalizeGridVisEvents({
    value: [{
      deviceId: 619,
      startTime: "2026-02-01T01:30:22Z",
      eventType: "VoltageUnder",
      phase: "L1-L2",
      duration: 323,
      minVoltage: 28908.2,
      maxVoltage: 30987.3,
    }],
  }, "fallback");

  assert.equal(readings.length, 1);
  assert.equal(readings[0].deviceId, "619");
  assert.equal(readings[0].metrics.EventType, "VoltageUnder");
  assert.equal(readings[0].metrics.MinVoltage, "28908.2");
  assert.equal(readings[0].metrics.Phase, "L1-L2");
});

test("normalizes GridVis event arrays with phase input and nanosecond timestamps", () => {
  const readings = normalizeGridVisEvents({ event: [{
    input: "L1", eventType: "VoltageUnder", min: 18.12, max: 192.26,
    startTime: "1792232153726300060", endTime: "1792232153886409820",
  }] }, "876");
  assert.equal(readings.length, 1);
  assert.equal(readings[0].metrics.Phase, "L1");
  assert.equal(readings[0].metrics.DurationMs, "160");
  assert.equal(readings[0].metrics.MinVoltage, "18.12");
  assert.equal(readings[0].metrics.MaxVoltage, "192.26");
  assert.equal(isPowerQualityEvent(readings[0]), true);
});

test("distinguishes power-quality events from operational events", () => {
  assert.equal(isPowerQualityEvent("VoltageUnder"), true);
  assert.equal(isPowerQualityEvent({ metrics: { EventType: "CurrentOver" } }), true);
  assert.equal(isPowerQualityEvent("DigitalInputActivated"), false);
  assert.equal(isPowerQualityEvent("TariffActivated"), false);
});

test("calculates retained voltage against configured nominal voltage", () => {
  assert.equal(Number(calculateRetainedVoltagePercent(28908.2, 33000).toFixed(2)), 87.6);
  assert.equal(calculateRetainedVoltagePercent("", 33000), null);
  assert.equal(calculateRetainedVoltagePercent(100, 0), null);
});

test("normalizes nanosecond event timestamps", () => {
  const readings = normalizeGridVisEvents({ value: [{
    eventType: "VoltageOutage",
    startTime: "1769909422000000000",
  }] }, "619");

  assert.match(readings[0].capturedAt, /^2026-02-01T/);
});
