import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { getAnalyticsThresholds } from "../js/domain/analytics-thresholds.mjs";
import { METRIC_TOLERANCES } from "../js/config/report-config.mjs";

test("builds applicable trend thresholds and respects selected tolerances", () => {
  assert.deepEqual(getAnalyticsThresholds({ key: "V_AVG", unit: "V" }, { min: 10450, max: 11550 }, "11kV").map((line) => line.value), [10450, 11550]);
  assert.deepEqual(getAnalyticsThresholds({ key: "V_AVG" }, { min: 10450, max: 11550 }, ""), []);
  assert.deepEqual(getAnalyticsThresholds({ key: "POWER_FACTOR" }, { min: 0.97, max: 1 }).map((line) => line.value), [0.97]);
  assert.deepEqual(getAnalyticsThresholds({ key: "POWER_FACTOR" }, METRIC_TOLERANCES.POWER_FACTOR).map((line) => line.value), [0.85]);
  assert.deepEqual(getAnalyticsThresholds({ key: "V_UNBALANCE" }, { max: 2 }).map((line) => line.value), [1.5, 2]);
  assert.deepEqual(getAnalyticsThresholds({ key: "TX_PRESSURE", unit: "mbar" }).map((line) => line.value), [200, 250]);
  assert.deepEqual(getAnalyticsThresholds({ key: "TX_PRESSURE", unit: "bar" }).map((line) => line.value), [0.2, 0.25]);
  assert.deepEqual(getAnalyticsThresholds({ key: "TX_PRESSURE", unit: "psi" }), []);
  assert.deepEqual(getAnalyticsThresholds({ key: "TX_TEMPERATURE", unit: "degC" }).map((line) => line.value), [70, 90]);
  assert.deepEqual(getAnalyticsThresholds({ key: "TX_TEMPERATURE", unit: "" }), []);
  assert.deepEqual(getAnalyticsThresholds({ key: "A_AVG" }, null), []);
});

test("chart renders labeled thresholds but not a threshold-only chart", () => {
  const source = fs.readFileSync(new URL("../app.mjs", import.meta.url), "utf8");
  const start = source.indexOf("function renderAnalyticsLineChart(");
  const end = source.indexOf("\nfunction ", start + 1);
  assert.ok(start >= 0 && end > start);
  const context = vm.createContext({ escapeHtml: String, renderAnalyticsChartEmpty(container) { container.innerHTML = "empty"; } });
  vm.runInContext(source.slice(start, end), context);
  const container = { innerHTML: "" };
  context.renderAnalyticsLineChart(container, { xLabels: ["1"], series: [{ values: [0.96] }], thresholds: [{ value: 0.95, label: "Minimum power factor", level: "critical" }] });
  assert.match(container.innerHTML, /Minimum power factor: 0\.95/);
  context.renderAnalyticsLineChart(container, { xLabels: ["1"], series: [{ values: [] }], thresholds: [0.95] });
  assert.equal(container.innerHTML, "empty");
});
