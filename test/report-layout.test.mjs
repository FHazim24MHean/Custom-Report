import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import {
  MAIN_INTAKE_REPORT_COLUMNS,
  NOMINAL_STATUS_COLUMNS,
  REPORT_METRIC_COLUMNS,
} from "../js/config/report-config.mjs";

test("report tables retain the reference columns without the three removed fields", () => {
  assert.deepEqual(REPORT_METRIC_COLUMNS, [
    "LV Voltage", "HV Voltage", "Load", "LV Power Factor",
    "LV Voltage Unbalance", "LV Current Unbalance", "TX Temperature", "TX Pressure",
  ]);
  for (const column of ["LV MSB Temp (from PLC)", "TX Voltage Ratio", "TX Oil Pressure"]) {
    assert.equal(MAIN_INTAKE_REPORT_COLUMNS.includes(column), false);
    assert.equal(NOMINAL_STATUS_COLUMNS.includes(column), false);
  }
});

test("PQ status does not occupy an insight grid column and empty load profiles are hidden", () => {
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const app = fs.readFileSync(new URL("../app.mjs", import.meta.url), "utf8");
  assert.ok(html.indexOf('id="analyticsPqStatus"') < html.indexOf('class="analytics-insight-grid"'));
  assert.match(app, /closest\("\.analytics-load-panel"\)\.classList\.toggle\("hidden", !selectedTable \|\| !profile\.sampleCount\)/);
});
