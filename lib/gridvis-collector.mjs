import { API_CONFIG, CAPABILITY_TYPE_PREFERENCES, EXTRA_NOMINAL_METRIC_DEFINITIONS } from "../js/config/report-config.mjs";
import { malaysiaDailyWindow, aggregateMalaysiaHourlyReadings } from "../js/domain/malaysia-daily-report.mjs";
import { buildUserDefinedReportRequestSpecs } from "../js/domain/value-description-aliases.mjs";
import { appendGridVisEventTypes } from "../js/domain/gridvis-event-types.mjs";
import { normalizeGridVisEvents, isPowerQualityEvent } from "../js/domain/gridvis-pq-events.mjs";
import { pressureToMillibar } from "../js/domain/report-math.mjs";
import { runTaskPool, fetchWithRetry } from "../js/api/request-pool.mjs";
import { choosePowerFactorReadings } from "../js/domain/power-factor-source.mjs";

const normalize = (value) => String(value || "").trim().toUpperCase();
const equal = (a, b) => normalize(a) === normalize(b);
const unitByMetric = Object.fromEntries(EXTRA_NOMINAL_METRIC_DEFINITIONS.map((item) => [item.key, item.unitColumn]));

export function planGridVisReportRequests(descriptions) {
  const items = Array.isArray(descriptions) ? descriptions : [];
  const match = (value, type) => items.find((item) => equal(item?.valueType?.value, value) && equal(item?.valueType?.type, type));
  const specifications = [];
  const pairs = API_CONFIG.nominalVoltageLinePairs.map((aliases) => aliases.map((alias) => match("U_Effective", alias)).find(Boolean));
  for (const [value, types] of [["U_Effective", pairs.every(Boolean) ? pairs.map((item) => item.valueType.type) : ["L1", "L2", "L3"]], ["I_Effective", ["L1", "L2", "L3"]]]) {
    types.forEach((type, index) => { if (match(value, type)) specifications.push({ queryValue: value, phase: type, key: `${value === "U_Effective" ? "V" : "A"}${index + 1}`, basis: value === "U_Effective" ? (pairs.every(Boolean) ? "line-line" : "phase") : "" }); });
  }
  const choose = (value, preferences = []) => {
    const candidates = items.filter((item) => equal(item?.valueType?.value, value));
    return preferences.map((type) => candidates.find((item) => equal(item.valueType.type, type))).find(Boolean) || candidates[0];
  };
  const add = (key, source) => { if (source) specifications.push({ queryValue: source.valueType.value, phase: source.valueType.type || null, key }); };
  const active = choose("PowerActive", CAPABILITY_TYPE_PREFERENCES.POWER_ACTIVE_SUM);
  items.filter((item) => equal(item?.valueType?.value, "CosPhi")).forEach((item) => add("POWER_FACTOR", item));
  add("POWER_ACTIVE_SUM", active);
  add("POWER_APPARENT_SUM", choose("PowerApparent", CAPABILITY_TYPE_PREFERENCES.POWER_APPARENT_SUM));
  for (const key of ["ACTIVE_ENERGY_CONSUMED", "ACTIVE_ENERGY_SUPPLIED"]) {
    const value = key === "ACTIVE_ENERGY_CONSUMED" ? "ActiveEnergyConsumed" : "ActiveEnergySupplied";
    add(key, choose(value, CAPABILITY_TYPE_PREFERENCES.ACTIVE_ENERGY));
  }
  for (const key of ["TOP_OIL_TEMPERATURE", "WINDING_TEMPERATURE"]) add(key, choose(key));
  add("TEMPERATURE_EXTERNAL", choose("Temperature", ["TEMP_EXTERN"]));
  const flattened = items.map((item) => item.valueType || {});
  for (const spec of buildUserDefinedReportRequestSpecs(flattened)) specifications.push({ queryValue: spec.queryValue, phase: spec.phase, key: spec.metricName });
  return specifications;
}

function validatePeriod(start, end) {
  const valid = (value) => /^\d{4}-\d{2}-\d{2}$/.test(String(value)) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
  if (!valid(start) || !valid(end)) throw new Error("Provide valid start and end dates.");
  const days = (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000 + 1;
  if (days < 1 || days > 31) throw new Error("Report period must be between 1 and 31 days.");
  return days;
}

function timestamp(value) {
  const raw = String(value ?? "").trim();
  if (!/^\d{16,}$/.test(raw)) throw new Error("Invalid historical startTime; expected nanoseconds.");
  const date = new Date(Number(BigInt(raw) / 1000000n));
  if (!Number.isFinite(date.getTime())) throw new Error("Historical timestamp is out of range.");
  return date.toISOString();
}

async function getJson(fetchImpl, url, headers, signal) {
  const timeout = AbortSignal.timeout(30000);
  const combinedSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const response = await fetchWithRetry(url, { headers: { ...headers, Accept: "application/json" }, signal: combinedSignal }, { retries: 2, fetchImpl });
  if (response.status === 204) return null;
  if (!response.ok) throw new Error(`GridVis returned HTTP ${response.status}.`);
  const text = await response.text();
  if (text.length > 16 * 1024 * 1024) throw new Error("GridVis response exceeds the 16 MB limit.");
  if (!text.trim()) throw new Error("GridVis returned an empty 200 response.");
  try { return JSON.parse(text); } catch { throw new Error("GridVis returned invalid JSON."); }
}

function parseValueList(payload, deviceId, spec, startMs, endMs) {
  if (payload === null) return [];
  if (!payload || !Array.isArray(payload.values) || !payload.valueType) throw new Error("Unsupported GridVis historical response shape.");
  if (Number(payload.timebase) !== 3600) throw new Error("GridVis did not confirm a 3600-second timebase.");
  if (!equal(payload.valueType.value, spec.queryValue) || (spec.phase && !equal(payload.valueType.type, spec.phase))) throw new Error("GridVis returned an unexpected value type or phase.");
  const sourceUnit = String(payload.valueType.unit || "");
  return payload.values.map((item) => {
    const capturedAt = timestamp(item.startTime);
    const ms = Date.parse(capturedAt);
    if ((ms + 8 * 3600000) % 3600000 !== 0) throw new Error("GridVis returned an hourly bucket that is not aligned to Malaysia time.");
    if (ms < startMs || ms >= endMs) return null;
    const convert = (value) => {
      if (value === null || value === undefined || String(value).trim() === "") return "";
      const number = Number(value);
      if (!Number.isFinite(number)) return "";
      if (spec.key === "TX_PRESSURE") return pressureToMillibar(number, sourceUnit) ?? number;
      return number;
    };
    const min = convert(item.min), max = convert(item.max), avg = convert(item.avg ?? item.average ?? item.mean ?? item.value);
    const metrics = { [spec.key]: avg, [`${spec.key}_Min`]: min, [`${spec.key}_Max`]: max };
    if (spec.basis) { metrics.V_BASIS = spec.basis; metrics.VUnit = sourceUnit; }
    else if (/^A\d+$/.test(spec.key)) metrics.AUnit = sourceUnit;
    else if (unitByMetric[spec.key]) metrics[unitByMetric[spec.key]] = spec.key === "TX_PRESSURE" && pressureToMillibar(0, sourceUnit) !== null ? "mbar" : sourceUnit;
    return { deviceId, capturedAt, metrics, ...(spec.key === "POWER_FACTOR" ? { powerFactorPhase: spec.phase || "" } : {}) };
  }).filter(Boolean);
}

export async function collectGridVisReport({ apiOrigin, upstreamHeaders = {}, fetchImpl = globalThis.fetch, projectName, deviceIds, startDate, endDate, signal, concurrency = 4 }) {
  const days = validatePeriod(startDate, endDate);
  const project = String(projectName || "").trim();
  const ids = [...new Set((Array.isArray(deviceIds) ? deviceIds : []).map(String).map((id) => id.trim()).filter(Boolean))];
  if (!project || !ids.length || ids.length > 100) throw new Error("Select a project and between 1 and 100 devices.");
  const origin = new URL(apiOrigin);
  if (!["http:", "https:"].includes(origin.protocol) || origin.username || origin.password) throw new Error("Invalid GridVis origin.");
  const window = malaysiaDailyWindow("custom", startDate, endDate);
  const startMs = Number(window.start.slice(7)) * 1000;
  const endMs = Number(window.end.slice(7)) * 1000 + 1000;
  const base = (id) => new URL(`/rest/1/projects/${encodeURIComponent(project)}/devices/${encodeURIComponent(id)}/`, origin);
  const failures = [], unavailable = [], coverageGaps = [], measurements = [], events = [];
  const catalogTasks = ids.map((deviceId) => async () => {
    const payload = await getJson(fetchImpl, new URL("hist/values", base(deviceId)), upstreamHeaders, signal);
    const list = Array.isArray(payload) ? payload : payload?.value;
    if (!Array.isArray(list)) throw new Error("Unsupported GridVis value-description response shape.");
    return { deviceId, specs: planGridVisReportRequests(list) };
  });
  const results = await runTaskPool(catalogTasks, { concurrency, signal });
  const jobs = [];
  results.forEach((result, index) => {
    const deviceId = ids[index];
    if (result.status === "rejected") { failures.push({ deviceId, stage: "discovery", error: result.reason.message }); return; }
    if (!result.value.specs.length) unavailable.push({ deviceId, stage: "discovery" });
    const voltageChannels = result.value.specs.filter((spec) => /^V[123]$/.test(spec.key));
    if (voltageChannels.length > 0 && voltageChannels.length !== 3) unavailable.push({ deviceId, stage: "discovery", metric: "voltage", error: "Fewer than three voltage channels available." });
    for (const spec of result.value.specs) jobs.push({ deviceId, spec });
  });
  const readingTasks = jobs.map(({ deviceId, spec }) => async () => {
    const url = new URL("histvalues", base(deviceId));
    url.searchParams.set("value", spec.queryValue);
    if (spec.phase) url.searchParams.set("type", spec.phase);
    url.searchParams.set("timebase", "3600"); url.searchParams.set("start", window.start); url.searchParams.set("end", window.end); url.searchParams.set("aggregate", "true"); url.searchParams.set("timezone", "Asia/Kuala_Lumpur");
    return parseValueList(await getJson(fetchImpl, url, upstreamHeaders, signal), deviceId, spec, startMs, endMs);
  });
  const readingResults = await runTaskPool(readingTasks, { concurrency, signal });
  readingResults.forEach((result, index) => {
    const { deviceId, spec } = jobs[index];
    if (result.status === "rejected") { failures.push({ deviceId, stage: "histvalues", metric: spec.key, error: result.reason.message }); return; }
    if (!result.value.length) { unavailable.push({ deviceId, stage: "histvalues", metric: spec.key }); return; }
    const validHours = new Set(result.value.filter((reading) => reading.metrics[spec.key] !== "").map((reading) => reading.capturedAt));
    if (validHours.size < days * 24) coverageGaps.push({ deviceId, metric: spec.key, observedHours: validHours.size, expectedHours: days * 24 });
    measurements.push(...aggregateMalaysiaHourlyReadings(result.value));
  });
  const eventTasks = ids.map((deviceId) => async () => {
    const url = new URL("hist/events", base(deviceId)); url.searchParams.set("start", window.start); url.searchParams.set("end", window.end); appendGridVisEventTypes(url.searchParams);
    const payload = await getJson(fetchImpl, url, upstreamHeaders, signal);
    if (payload !== null && !Array.isArray(payload) && ![payload.event, payload.events, payload.value, payload.data, payload.items].some(Array.isArray)) throw new Error("Unsupported GridVis event response shape.");
    const source = payload === null ? [] : Array.isArray(payload) ? payload : [payload.event, payload.events, payload.value, payload.data, payload.items].find(Array.isArray);
    const normalized = normalizeGridVisEvents(payload || [], deviceId);
    if (normalized.length !== source.length) throw new Error("One or more GridVis events could not be parsed.");
    return normalized.filter(isPowerQualityEvent);
  });
  const eventResults = await runTaskPool(eventTasks, { concurrency, signal });
  eventResults.forEach((result, index) => result.status === "fulfilled" ? events.push(...result.value) : failures.push({ deviceId: ids[index], stage: "events", error: result.reason.message }));
  return { projectName: project, deviceIds: ids, startDate, endDate, timeZone: "Asia/Kuala_Lumpur", measurements: choosePowerFactorReadings(measurements), events, failures, unavailable, coverageGaps, complete: failures.length === 0 && unavailable.length === 0 && coverageGaps.length === 0 };
}
