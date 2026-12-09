import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { runTaskPool } from "../js/api/request-pool.mjs";
import { malaysiaDailyWindow } from "../js/domain/malaysia-daily-report.mjs";
import { choosePowerFactorReadings, fetchPowerFactorByPriority } from "../js/domain/power-factor-source.mjs";

test("report fetch requests L2 only for days without usable L1", async () => {
  const source = fs.readFileSync(new URL("../app.mjs", import.meta.url), "utf8");
  const start = source.indexOf("async function fetchReportRows(");
  const end = source.indexOf("\nfunction formatPqFailedDevice(", start);
  assert.ok(start >= 0 && end > start);
  const first = Date.parse("2026-10-31T16:00:00Z"), second = first + 86400000;
  const calls = [];
  const context = vm.createContext({
    state: { latestApiUrls: [] }, API_CONFIG: { nominalValueMetrics: [], nominalValuePhases: [] },
    logApi() {}, setStatus() {}, runTaskPool, malaysiaDailyWindow, fetchPowerFactorByPriority, choosePowerFactorReadings,
    async fetchDeviceValueDescriptionsForDevices() { return new Map([["619", []]]); },
    buildNominalRequestSpecsForDevice() { return [{ metricName: "POWER_FACTOR", queryValue: "CosPhi", phase: "L2", nativeTimebases: [900] }, { metricName: "POWER_FACTOR", queryValue: "CosPhi", phase: "L1", nativeTimebases: [900] }]; },
    buildHistoryUrl(_project, _id, _filters, options) { return options.phase; },
    async fetchNominalReportReadings(_url, _project, deviceId, _filters, _value, _metric, phase, _timebases, missing) {
      calls.push({ phase, missing: [...missing] });
      return [{ deviceId, capturedAt: new Date(phase === "L1" ? first : second).toISOString(), powerFactorPhase: phase, metrics: { POWER_FACTOR: phase === "L1" ? 0.9 : 0.8 } }];
    },
  });
  vm.runInContext(source.slice(start, end), context);
  const result = await context.fetchReportRows("A", ["619"], { type: "histvalues", range: "custom", startDate: "2026-11-01", endDate: "2026-11-02", malaysiaDaily: true });
  assert.deepEqual(calls, [{ phase: "L1", missing: [first, second] }, { phase: "L2", missing: [second] }]);
  assert.deepEqual(Array.from(result, (item) => item.metrics.POWER_FACTOR), [0.9, 0.8]);
});
