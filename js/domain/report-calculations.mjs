import { buildDerivedNominalMetrics, calculateAverageFromMetricKeys, evaluateUpperLimit, isValueWithinToleranceWarningBand, parseNumericValue, pressureToMillibar } from "./report-math.mjs";
import { METRIC_TOLERANCES, TRANSFORMER_SENSOR_LIMITS } from "../config/report-config.mjs";

export function calculateTransformerRatio(htRow, lvRow, voltageMetrics = ["V1", "V2", "V3"]) {
  const ht = calculateAverageFromMetricKeys(htRow, voltageMetrics);
  const lv = calculateAverageFromMetricKeys(lvRow, voltageMetrics);
  return Number.isFinite(ht) && Number.isFinite(lv) && lv > 0 ? (ht / lv).toFixed(2) : "";
}

export function evaluateMetricValues(row, metricKey, tolerance, { upperOnly = false } = {}) {
  const values = [
    { bound: "Min", raw: row?.[`${metricKey}_Min`] },
    { bound: "Max", raw: row?.[`${metricKey}_Max`] },
    { bound: "Value", raw: row?.[metricKey] },
  ].map((entry) => ({ ...entry, value: parseNumericValue(entry.raw) }));
  if (metricKey === "POWER_FACTOR") {
    if (!Number.isFinite(tolerance?.min) || !values.some((entry) => Number.isFinite(entry.value))) return { available: false, pass: false, warning: false, failures: [] };
    const failures = values.filter((entry) => Number.isFinite(entry.value) && entry.value < tolerance.min).map((entry) => ({ ...entry, limit: tolerance.min, operator: "<" }));
    return { available: true, pass: failures.length === 0, warning: false, failures };
  }
  if (upperOnly) {
    const result = evaluateUpperLimit(values.map((entry) => entry.raw), tolerance?.max);
    return { ...result, failures: result.available && !result.pass ? values.filter((entry) => Number.isFinite(entry.value) && entry.value > tolerance.max).map((entry) => ({ ...entry, limit: tolerance.max, operator: ">" })) : [] };
  }
  if (!Number.isFinite(tolerance?.min) || !Number.isFinite(tolerance?.max) || !values.some((entry) => Number.isFinite(entry.value))) return { available: false, pass: false, warning: false, failures: [] };
  const outside = values.filter((entry) => Number.isFinite(entry.value) && (entry.value < tolerance.min || entry.value > tolerance.max));
  const boundFailures = outside.filter((entry) => entry.bound !== "Value");
  const failures = (boundFailures.length ? boundFailures : outside).map((entry) => ({ ...entry, limit: entry.value < tolerance.min ? tolerance.min : tolerance.max, operator: entry.value < tolerance.min ? "<" : ">" }));
  return { available: true, pass: outside.length === 0, warning: outside.length === 0 && values.some((entry) => Number.isFinite(entry.value) && isValueWithinToleranceWarningBand(entry.value, tolerance)), failures };
}

export function evaluateTransformerSensor(row, metricKey) {
  const limits = TRANSFORMER_SENSOR_LIMITS[metricKey];
  if (!limits) return { available: false, pass: false, warning: false, failures: [] };
  const unit = String(row?.[metricKey === "TX_PRESSURE" ? "TxPressureUnit" : "TxTemperatureUnit"] || "").trim();
  const convert = metricKey === "TX_PRESSURE" ? (value) => pressureToMillibar(value, unit) :
    (value) => /^(?:°c|degc|c|celsius)$/i.test(unit) ? parseNumericValue(value) : null;
  const values = [row?.[metricKey], row?.[`${metricKey}_Max`]].map(convert).filter((value) => value !== null && Number.isFinite(value));
  if (!values.length) return { available: false, pass: false, warning: false, failures: [] };
  const max = Math.max(...values);
  return { available: true, pass: max < limits.critical, warning: max >= limits.warning && max < limits.critical, failures: [] };
}

export function getTransformerSensorDisplayValue(row, metricKey) {
  const unitKey = metricKey === "TX_PRESSURE" ? "TxPressureUnit" : "TxTemperatureUnit";
  const maximum = row?.[`${metricKey}_Max`];
  const status = evaluateTransformerSensor({ [metricKey]: maximum, [unitKey]: row?.[unitKey] }, metricKey);
  return status.available && (!status.pass || status.warning) ? maximum : row?.[metricKey];
}

export function mergeCollectedReadings(readings) {
  const byDevice = new Map();
  for (const reading of Array.isArray(readings) ? readings : []) {
    const id = String(reading?.deviceId || "");
    const date = String(reading?.capturedAt || "");
    if (!id || !date || !reading.metrics || typeof reading.metrics !== "object") continue;
    if (!byDevice.has(id)) byDevice.set(id, new Map());
    const rows = byDevice.get(id);
    if (!rows.has(date)) rows.set(date, { _capturedAt: date });
    Object.assign(rows.get(date), reading.metrics);
  }
  return byDevice;
}

export function calculateTransformerLoad(row, ratedKva) {
  const rating = Number(ratedKva);
  const unit = String(row?.PowerApparentSumUnit || "").trim().toUpperCase();
  const scale = { VA: 0.001, KVA: 1, MVA: 1000 }[unit];
  if (!(rating > 0) || !scale) return {};
  const result = {};
  for (const suffix of ["", "_Min", "_Max"]) {
    const value = parseNumericValue(row?.[`POWER_APPARENT_SUM${suffix}`]);
    if (Number.isFinite(value) && value >= 0) result[`LOAD_PERCENT${suffix}`] = String(Number((value * scale / rating * 100).toPrecision(12)));
  }
  return result;
}

export function calculateMappedDeviceLoad(grouped, mappings, deviceId, capturedAt) {
  const outgoing = mappings.filter((item) => String(item.htDeviceId) === String(deviceId));
  const incoming = mappings.filter((item) => String(item.lvDeviceId) === String(deviceId));
  const applicable = outgoing.length ? outgoing : incoming;
  if (!applicable.length) return {};
  if (applicable.length === 1) {
    const mapping = applicable[0];
    return calculateTransformerLoad(grouped.get(String(mapping.lvDeviceId))?.get(capturedAt), mapping.ratedKva);
  }
  let totalRating = 0;
  let totalKva = 0;
  for (const mapping of applicable) {
    const rating = Number(mapping.ratedKva);
    const row = grouped.get(String(mapping.lvDeviceId))?.get(capturedAt);
    const load = calculateTransformerLoad(row, rating);
    if (!(rating > 0) || load.LOAD_PERCENT === undefined) return {};
    totalRating += rating;
    totalKva += Number(load.LOAD_PERCENT) * rating / 100;
  }
  // Independent daily extrema are not necessarily simultaneous and cannot be summed.
  return { LOAD_PERCENT: String(Number((totalKva / totalRating * 100).toPrecision(12))) };
}

export function buildTransformerLoadReadings(readings, selectedDeviceIds, mappings) {
  const grouped = mergeCollectedReadings(readings);
  const result = [];
  for (const id of selectedDeviceIds.map(String)) {
    const targetRows = grouped.get(id);
    if (!targetRows) continue;
    for (const capturedAt of targetRows.keys()) {
      const metrics = calculateMappedDeviceLoad(grouped, mappings, id, capturedAt);
      if (Object.keys(metrics).length) result.push({ deviceId: id, capturedAt, metrics });
    }
  }
  return result;
}

export function buildCalculatedDeviceReadings(readings, options = {}) {
  const grouped = mergeCollectedReadings(readings);
  const selected = [...new Set((Array.isArray(options.selectedDeviceIds) ? options.selectedDeviceIds : []).map(String))];
  const mappings = Array.isArray(options.transformerMappings) ? options.transformerMappings : [];
  const output = [];
  for (const id of selected) {
    const rows = grouped.get(id);
    if (!rows) continue;
    const relatedMappings = mappings.filter((item) => String(item.htDeviceId) === id || String(item.lvDeviceId) === id);
    const mapping = relatedMappings.length === 1 ? relatedMappings[0] : null;
    for (const [capturedAt, row] of [...rows.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const metrics = { ...row, ...buildDerivedNominalMetrics(row) };
      delete metrics.LOAD_PERCENT;
      delete metrics.LOAD_PERCENT_Min;
      delete metrics.LOAD_PERCENT_Max;
      Object.assign(metrics, calculateMappedDeviceLoad(grouped, mappings, id, capturedAt));
      if (mapping) {
        const ht = grouped.get(String(mapping.htDeviceId))?.get(capturedAt);
        const lv = grouped.get(String(mapping.lvDeviceId))?.get(capturedAt);
        const ratio = calculateTransformerRatio(ht, lv);
        if (ratio) metrics.TRANSFORMATION_RATIO = ratio;
      }
      const results = {};
      for (const key of ["LOAD_PERCENT", "POWER_FACTOR", "TRANSFORMATION_RATIO", "V_UNBALANCE", "A_UNBALANCE"]) {
        const override = options.thresholdOverridesByDevice?.[id]?.[key];
        const tolerance = Number.isFinite(override?.min) && Number.isFinite(override?.max) ? override : METRIC_TOLERANCES[key];
        results[key] = evaluateMetricValues(metrics, key, tolerance, { upperOnly: key === "V_UNBALANCE" || key === "A_UNBALANCE" });
      }
      results.TX_TEMPERATURE = evaluateTransformerSensor(metrics, "TX_TEMPERATURE");
      results.TX_PRESSURE = evaluateTransformerSensor(metrics, "TX_PRESSURE");
      output.push({ deviceId: id, capturedAt, metrics, compliance: results, transformerMapping: mapping || null });
    }
  }
  return output;
}
