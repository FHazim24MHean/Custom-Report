import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { SaxesParser } from "saxes";
import { API_CONFIG, EXTRA_NOMINAL_METRIC_DEFINITIONS, NOMINAL_METRIC_DEFINITIONS } from "../js/config/report-config.mjs";
import { aggregateMalaysiaHourlyReadings, malaysiaDailyWindow } from "../js/domain/malaysia-daily-report.mjs";
import { batchPowerFactorDays, choosePowerFactorReadings, fetchPowerFactorBatch, withPowerFactorNativeFallback } from "../js/domain/power-factor-source.mjs";
import { evaluateMetricValues } from "../js/domain/report-calculations.mjs";
import { runTaskPool } from "../js/api/request-pool.mjs";

class XmlNode {
  constructor(name) { this.name = name; this.children = []; this.text = ""; }
  get textContent() { return this.text + this.children.map((child) => child.textContent).join(""); }
  querySelectorAll(selector) {
    let nodes = [this];
    for (const name of selector.split(/\s*>\s*/)) nodes = nodes.flatMap((node) => node.children.filter((child) => child.name === name));
    return nodes;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

class TestDomParser {
  parseFromString(text) {
    const root = new XmlNode("document"), stack = [root], parser = new SaxesParser();
    parser.on("opentag", (tag) => { const node = new XmlNode(tag.name); stack.at(-1).children.push(node); stack.push(node); });
    parser.on("text", (value) => { stack.at(-1).text += value; });
    parser.on("closetag", () => stack.pop());
    parser.write(text).close();
    return root;
  }
}

test("device 619 CosPhi XML survives native parsing, MYT aggregation, selection and compliance", async () => {
  const xml = `<?xml version="1.0"?><valuelist><online>false</online><timebase>900</timebase><valueType><type>L1</type><unit></unit><value>CosPhi</value></valueType><values><avg>0.6285606622695923</avg><endTime>1793463300000000000</endTime><max>0.6854586601257324</max><min>0.5829300284385681</min><startTime>1793462400000000000</startTime></values><values><avg>0.6361175775527954</avg><endTime>1793464200000000000</endTime><max>0.9127513766288757</max><min>0.5852314233779907</min><startTime>1793463300000000000</startTime></values></valuelist>`;
  const source = fs.readFileSync(new URL("../app.mjs", import.meta.url), "utf8");
  const names = ["normalizeNominalValueXml", "readXmlNodeText", "nanoEpochToIso", "getNominalColumnKey", "getNominalUnitColumnKey", "getNominalMetricDefinition", "getExtraNominalMetricDefinition", "getPhaseNumber", "roundTo2Decimals", "deriveAverageFromBounds"];
  const functions = names.map((name) => {
    const start = source.indexOf(`function ${name}(`);
    assert.notEqual(start, -1, name);
    const next = source.slice(start + 1).search(/\n(?:async )?function /);
    return source.slice(start, next < 0 ? undefined : start + 1 + next);
  });
  const context = vm.createContext({ DOMParser: TestDomParser, API_CONFIG, EXTRA_NOMINAL_METRIC_DEFINITIONS, NOMINAL_METRIC_DEFINITIONS, logApi() {}, pressureToMillibar() { return null; } });
  vm.runInContext(functions.join("\n"), context);
  const native = context.normalizeNominalValueXml(xml, "619", "POWER_FACTOR", "L1");
  assert.equal(native.length, 2);
  assert.equal(native[0].metrics.POWER_FACTOR, "0.6285606622695923");
  const result = await withPowerFactorNativeFallback(async () => aggregateMalaysiaHourlyReadings(native), async () => [], [Date.parse("2026-10-31T16:00:00Z")]);
  const selected = choosePowerFactorReadings(result);
  assert.equal(selected[0].metrics.POWER_FACTOR, "0.632339");
  assert.equal(selected[0].capturedAt, "2026-10-31T16:00:00.000Z");
  assert.equal(evaluateMetricValues(selected[0].metrics, "POWER_FACTOR", { min: 0.9, max: 1 }).available, true);
  const start = source.indexOf("async function fetchNominalReportReadings(");
  const end = source.indexOf("\nasync function fetchNominalDailyReadings(", start);
  assert.ok(start >= 0 && end > start);
  const calls = [];
  Object.assign(context, {
    state: { latestApiUrls: [] }, malaysiaDailyWindow, aggregateMalaysiaHourlyReadings,
    batchPowerFactorDays, fetchPowerFactorBatch, withPowerFactorNativeFallback, runTaskPool,
    buildHistoryUrl(_project, _id, filters) { calls.push(filters); return "native"; },
    async getText() { return xml; },
    async fetchNominalDailyReadings() { throw new Error("Daily request must not be required"); },
  });
  vm.runInContext(source.slice(start, end), context);
  const fetched = await context.fetchNominalReportReadings("unused", "project", "619", { malaysiaDaily: true, range: "custom", startDate: "2026-11-01", endDate: "2026-11-01" }, "CosPhi", "POWER_FACTOR", "L1", [900, 600]);
  assert.equal(fetched[0].metrics.POWER_FACTOR, "0.632339");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].timebase, 900);
  calls.length = 0;
  context.getText = async () => { if (calls.at(-1).timebase === 900) throw new Error("API request failed (500)"); return xml; };
  const fallback = await context.fetchNominalReportReadings("unused", "project", "619", { malaysiaDaily: true, range: "custom", startDate: "2026-11-01", endDate: "2026-11-01" }, "CosPhi", "POWER_FACTOR", "L1", [900, 600]);
  assert.equal(fallback[0].metrics.POWER_FACTOR, "0.628561");
  assert.deepEqual(calls.map((item) => item.timebase), [900, 600]);
});
