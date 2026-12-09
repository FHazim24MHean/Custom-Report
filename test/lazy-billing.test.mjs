import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

test("billing loads once per report, uses the report snapshot and ignores stale responses", async () => {
  const source = fs.readFileSync(new URL("../app.mjs", import.meta.url), "utf8");
  const start = source.indexOf("async function loadBillingForReport(");
  const end = source.indexOf("\nfunction renderAnalyticsPage(", start);
  assert.ok(start >= 0 && end > start);
  const session = { projectName: "A", reportType: "histvalues", deviceIds: ["1"], range: "lastmonth", billingWindow: { start: "UTCSEC_1", end: "UTCSEC_2" }, billingTimebase: 3600 };
  const state = { reportSession: session, billingLoadStatus: "idle", activeResultTab: "billing", billingTariff: {} };
  let resolve, calls = 0, captured;
  const context = vm.createContext({
    state, AbortController, console,
    renderBillingLoadingState() {}, renderBillingAnalytics() {}, recalculateBillingButton: {},
    fetchBillingIntervalReadings(project, ids, filters, options) {
      calls++; captured = { project, ids, filters, options };
      return new Promise((done) => { resolve = done; });
    },
  });
  vm.runInContext(source.slice(start, end), context);
  const first = context.loadBillingForReport();
  await context.loadBillingForReport();
  assert.equal(calls, 1);
  assert.equal(captured.project, "A");
  assert.equal(captured.filters.windowOverride, session.billingWindow);
  assert.equal(captured.options.timebase, 3600);
  resolve({ readings: [{ deviceId: "1" }], timebase: 3600, warning: "" });
  await first;
  assert.equal(state.billingLoadStatus, "ready");
  assert.equal(state.billingTariff.touDataAvailable, false);
  await context.loadBillingForReport();
  assert.equal(calls, 1);
  const stale = context.loadBillingForReport(true);
  const other = { ...session, projectName: "B" };
  state.reportSession = other;
  state.latestBillingReadings = [];
  resolve({ readings: [{ deviceId: "old" }], timebase: 3600, warning: "" });
  await stale;
  assert.deepEqual(state.latestBillingReadings, []);
  state.billingLoadStatus = "idle";
  context.fetchBillingIntervalReadings = async () => { throw new Error("GridVis unavailable"); };
  await context.loadBillingForReport();
  assert.equal(state.billingLoadStatus, "error");
  assert.match(state.billingDataError, /GridVis unavailable/);
  context.fetchBillingIntervalReadings = async () => ({ readings: [{ deviceId: "new" }], timebase: 900, warning: "" });
  await context.loadBillingForReport(true);
  assert.equal(state.billingLoadStatus, "ready");
  assert.equal(state.latestBillingReadings[0].deviceId, "new");
  assert.equal(state.billingTariff.touDataAvailable, true);
});
