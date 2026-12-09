import test from "node:test";
import assert from "node:assert/strict";
import { collectGridVisReport, planGridVisReportRequests } from "../lib/gridvis-collector.mjs";

const description = (value, type, unit = "V") => ({ valueType: { value, type, unit } });
const catalogue = [description("U_Effective", "L1"), description("U_Effective", "L2"), description("U_Effective", "L3"), description("U_Effective", "L2L1"), description("U_Effective", "L3L2"), description("U_Effective", "L1L3"), description("I_Effective", "L1", "A")];
test("requests available CosPhi channels rather than calculating power factor", () => {
  const power = [description("PowerActive", "SUM13"), description("PowerApparent", "SUM13")];
  const specs = planGridVisReportRequests([...power, description("CosPhi", "L1"), description("CosPhi", "SUM13")]);
  const pf = specs.filter((item) => item.key === "POWER_FACTOR");
  assert.deepEqual(pf.map((item) => item.phase), ["L1", "SUM13"]);
  assert.equal(pf[0].queryValue, "CosPhi");
  assert.equal(planGridVisReportRequests(power).some((item) => item.key === "POWER_FACTOR"), false);
  assert.equal(planGridVisReportRequests(power).some((item) => item.key === "POWER_APPARENT_SUM"), true);
});
test("discovers line-to-line channels when all three are present", () => {
  const specs = planGridVisReportRequests(catalogue);
  assert.deepEqual(specs.filter((item) => item.basis).map((item) => item.phase), ["L2L1", "L3L2", "L1L3"]);
  assert.deepEqual(planGridVisReportRequests(catalogue.filter((item) => item.valueType.type !== "L1L3")).filter((item) => item.basis).map((item) => item.phase), ["L1", "L2", "L3"]);
});

test("collects GridVis JSON using Malaysia-day bounds and flags missing hourly data", async () => {
  const calls = [];
  const fetchImpl = async (input, options) => {
    const url = new URL(input); calls.push(url); assert.equal(options.headers.Authorization, "Basic secret");
    if (url.pathname.endsWith("/hist/values")) return Response.json({ value: catalogue });
    if (url.pathname.endsWith("/hist/events")) return Response.json({ event: [{ eventType: "VoltageUnder", input: "L1", startTime: "1796486400000000000", endTime: "1796486400160000000", min: 200 }] });
    return Response.json({ timebase: 3600, valueType: { value: url.searchParams.get("value"), type: url.searchParams.get("type"), unit: "V" }, values: [{ startTime: "1796486400000000000", avg: 415, min: 410, max: 420 }] });
  };
  const result = await collectGridVisReport({ apiOrigin: "http://gridvis:8080", projectName: "Site 1", deviceIds: ["1", "1"], startDate: "2026-12-06", endDate: "2026-12-06", fetchImpl, upstreamHeaders: { Authorization: "Basic secret" } });
  assert.equal(result.deviceIds.length, 1);
  assert.equal(result.measurements.length, 4);
  assert.equal(result.events.length, 1);
  assert.equal(result.complete, false);
  assert.equal(result.coverageGaps[0].expectedHours, 24);
  const request = calls.find((url) => url.pathname.endsWith("/histvalues"));
  assert.equal(request.searchParams.get("timebase"), "3600");
  assert.equal(request.searchParams.get("start"), "UTCSEC_1796486400");
});

test("surfaces discovery and event errors instead of claiming completion", async () => {
  const fetchImpl = async (input) => new URL(input).pathname.endsWith("/hist/events") ? new Response("down", { status: 500 }) : Response.json({ unexpected: [] });
  const result = await collectGridVisReport({ apiOrigin: "http://gridvis:8080", projectName: "A", deviceIds: ["1"], startDate: "2026-12-06", endDate: "2026-12-06", fetchImpl });
  assert.equal(result.complete, false);
  assert.deepEqual(result.failures.map((failure) => failure.stage), ["discovery", "events"]);
  await assert.rejects(collectGridVisReport({ apiOrigin: "http://gridvis:8080", projectName: "A", deviceIds: ["1"], startDate: "2026-02-30", endDate: "2026-02-30", fetchImpl }), /valid/);
});
