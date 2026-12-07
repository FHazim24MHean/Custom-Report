import { buildDerivedNominalMetrics, calculateAverageFromMetricKeys, evaluateUpperLimit, isValueWithinToleranceWarningBand, parseNumericValue } from "./report-math.mjs";
import { METRIC_TOLERANCES } from "../config/report-config.mjs";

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

export function buildCalculatedDeviceReadings(readings, options = {}) {
  const grouped = mergeCollectedReadings(readings);
  const selected = [...new Set((Array.isArray(options.selectedDeviceIds) ? options.selectedDeviceIds : []).map(String))];
  const mappings = Array.isArray(options.transformerMappings) ? options.transformerMappings : [];
  const output = [];
  for (const id of selected) {
    const rows = grouped.get(id);
    if (!rows) continue;
    const mapping = mappings.find((item) => String(item.htDeviceId) === id || String(item.lvDeviceId) === id);
    for (const [capturedAt, row] of [...rows.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const metrics = { ...row, ...buildDerivedNominalMetrics(row) };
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
      output.push({ deviceId: id, capturedAt, metrics, compliance: results, transformerMapping: mapping || null });
    }
  }
  return output;
}
