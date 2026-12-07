export function parseNumericValue(value) {
  const text = value === null || value === undefined ? "" : String(value).trim();
  if (!text) {
    return Number.NaN;
  }
  const direct = Number(text);
  if (Number.isFinite(direct)) {
    return direct;
  }
  const match = text.match(/-?\d+(\.\d+)?/);
  return match ? Number(match[0]) : Number.NaN;
}

export function pressureToMillibar(value, unit) {
  const text = String(value ?? "").trim();
  const number = Number(text);
  if (!text || !Number.isFinite(number)) return null;
  const normalized = String(unit || "").trim().toLowerCase();
  if (normalized === "bar") return number * 1000;
  if (normalized === "mbar" || normalized === "millibar" || normalized === "millibars") return number;
  return null;
}

export function formatVoltageBreachValues(details) {
  return (Array.isArray(details) ? details : []).map((detail) => {
    const bound = String(detail?.bound || "");
    const channel = String(detail?.channel || "");
    const value = String(detail?.value || "");
    return value ? `${bound}${channel ? ` ${channel}` : ""}: ${value}` : "";
  }).filter(Boolean).join(" | ");
}

export function normalizeMetricKey(metric) {
  const metricKey = String(metric || "").trim().toUpperCase();
  const voltageDisplayMatch = metricKey.match(/^VOLTAGE,\s*V(\d+)$/);
  if (voltageDisplayMatch) {
    return `V${voltageDisplayMatch[1]}`;
  }
  const currentDisplayMatch = metricKey.match(/^CURRENT,\s*A(\d+)$/);
  if (currentDisplayMatch) {
    return `A${currentDisplayMatch[1]}`;
  }
  const voltageMatch = metricKey.match(/^VOLTAGE(\d+)$/);
  if (voltageMatch) {
    return `V${voltageMatch[1]}`;
  }
  const currentMatch = metricKey.match(/^CURRENT(\d+)$/);
  if (currentMatch) {
    return `A${currentMatch[1]}`;
  }
  return metricKey;
}

export function calculateAverageFromMetricKeys(row, metricKeys) {
  const numericValues = (Array.isArray(metricKeys) ? metricKeys : [])
    .map((metricKey) => parseNumericValue(row?.[metricKey]))
    .filter((value) => Number.isFinite(value));
  if (!numericValues.length) {
    return Number.NaN;
  }
  return numericValues.reduce((total, value) => total + value, 0) / numericValues.length;
}

export function evaluateVoltageChannelsAgainstAverage(row, metricKeys = ["V1", "V2", "V3"]) {
  const keys = Array.isArray(metricKeys) ? metricKeys : [];
  const values = keys.map((key) => parseNumericValue(row?.[key]));
  if (keys.length !== 3 || values.some((value) => !Number.isFinite(value) || value <= 0)) {
    return { available: false, channels: [] };
  }
  const average = values.reduce((sum, value) => sum + value, 0) / values.length;
  const min = average * 0.9;
  const max = average * 1.1;
  return {
    available: true,
    average,
    min,
    max,
    channels: keys.map((key, index) => ({
      key,
      value: values[index],
      pass: values[index] >= min && values[index] <= max,
    })),
  };
}

export function describeVoltageChannels(row) {
  const count = ["V1", "V2", "V3"].filter((key) => {
    const value = parseNumericValue(row?.[key]);
    return Number.isFinite(value) && value > 0;
  }).length;
  if (!count) return "";
  const basis = row?.V_BASIS === "line-line" ? "line-to-line" : "phase";
  return `${count} ${basis} ${count === 1 ? "channel" : "channels"}`;
}

export function getLineVoltageDisplayValue(row) {
  const check = evaluateVoltageChannelsAgainstAverage(row);
  if (!check.available) return { value: Number.NaN, estimated: false };
  const unit = String(row?.VUnit || "").trim().toLowerCase();
  if (!["v", "kv"].includes(unit)) return { value: Number.NaN, estimated: false };
  const average = check.average * (unit === "kv" ? 1000 : 1);
  if (row?.V_BASIS === "line-line") return { value: average, estimated: false };
  if (row?.V_BASIS === "phase") return { value: average * Math.sqrt(3), estimated: true };
  return { value: Number.NaN, estimated: false };
}

export function evaluateVoltageAgainstTolerance(row, tolerance) {
  const check = evaluateVoltageChannelsAgainstAverage(row);
  const basis = row?.V_BASIS;
  const unit = String(row?.VUnit || "").trim().toLowerCase();
  if (!check.available || !["phase", "line-line"].includes(basis) || !["v", "kv"].includes(unit) ||
      !Number.isFinite(tolerance?.min) || !Number.isFinite(tolerance?.max)) {
    return { available: false, pass: false, warning: false, failures: [] };
  }
  const scale = (unit === "kv" ? 1000 : 1) * (basis === "phase" ? Math.sqrt(3) : 1);
  const failures = [];
  let warning = false;
  for (const key of ["V1", "V2", "V3"]) {
    for (const [suffix, bound] of [["", "Average"], ["_Min", "Min"], ["_Max", "Max"]]) {
      const raw = parseNumericValue(row?.[`${key}${suffix}`]);
      if (!Number.isFinite(raw)) continue;
      const value = raw * scale;
      if (value < tolerance.min || value > tolerance.max) {
        failures.push({ key, bound, value, limit: value < tolerance.min ? tolerance.min : tolerance.max, operator: value < tolerance.min ? "<" : ">" });
      } else if (isValueWithinToleranceWarningBand(value, tolerance)) warning = true;
    }
  }
  return { available: true, pass: failures.length === 0, warning: failures.length === 0 && warning, failures };
}

export function calculatePercentUnbalanceFromMetricKeys(row, metricKeys) {
  const numericValues = (Array.isArray(metricKeys) ? metricKeys : [])
    .map((metricKey) => parseNumericValue(row?.[metricKey]))
    .filter((value) => Number.isFinite(value));
  if (numericValues.length < 2) {
    return Number.NaN;
  }

  const average = numericValues.reduce((total, value) => total + value, 0) / numericValues.length;
  if (!Number.isFinite(average) || average === 0) {
    return Number.NaN;
  }

  const maxDeviation = Math.max(
    ...numericValues.map((value) => Math.abs(value - average))
  );
  return (maxDeviation / average) * 100;
}

export function formatDerivedRatioValue(numerator, denominator, options = {}) {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator === 0) {
    return "";
  }

  let ratio = numerator / denominator;
  if (Number.isFinite(options?.clampMin)) {
    ratio = Math.max(options.clampMin, ratio);
  }
  if (Number.isFinite(options?.clampMax)) {
    ratio = Math.min(options.clampMax, ratio);
  }
  return ratio.toFixed(2);
}

export function deriveRatioMetric(row, numeratorMetricKey, denominatorMetricKey, options = {}) {
  const numeratorValue = parseNumericValue(row?.[numeratorMetricKey]);
  const denominatorValue = parseNumericValue(row?.[denominatorMetricKey]);
  const numeratorMin = parseNumericValue(row?.[`${numeratorMetricKey}_Min`]);
  const numeratorMax = parseNumericValue(row?.[`${numeratorMetricKey}_Max`]);
  const denominatorMin = parseNumericValue(row?.[`${denominatorMetricKey}_Min`]);
  const denominatorMax = parseNumericValue(row?.[`${denominatorMetricKey}_Max`]);

  return {
    value: formatDerivedRatioValue(numeratorValue, denominatorValue, options),
    min: formatDerivedRatioValue(numeratorMin, denominatorMax, options),
    max: formatDerivedRatioValue(numeratorMax, denominatorMin, options),
  };
}

export function isValueWithinToleranceWarningBand(value, tolerance, edgeBandRatio = 0.2) {
  const numericValue = Number(value);
  if (
    !Number.isFinite(numericValue) ||
    !Number.isFinite(tolerance?.min) ||
    !Number.isFinite(tolerance?.max)
  ) {
    return false;
  }

  const span = tolerance.max - tolerance.min;
  if (!Number.isFinite(span) || span <= 0) {
    return false;
  }

  const lowerWarningLimit = tolerance.min + span * edgeBandRatio;
  const upperWarningLimit = tolerance.max - span * edgeBandRatio;
  return numericValue <= lowerWarningLimit || numericValue >= upperWarningLimit;
}

export function evaluateUpperLimit(values, maximum, warningRatio = 0.75) {
  const numericValues = (Array.isArray(values) ? values : [])
    .map(parseNumericValue)
    .filter(Number.isFinite);
  if (!Number.isFinite(maximum) || !numericValues.length) {
    return { available: false, pass: false, warning: false };
  }
  const highest = Math.max(...numericValues);
  const pass = highest <= maximum;
  return { available: true, pass, warning: pass && highest >= maximum * warningRatio };
}

export function buildDerivedNominalMetrics(row) {
  const safeRow = row && typeof row === "object" ? row : {};
  const derived = {};

  addThreePhaseMetrics(derived, safeRow, "V", "V_AVG", "V_UNBALANCE");
  addThreePhaseMetrics(derived, safeRow, "A", "A_AVG", "A_UNBALANCE");

  if (!Number.isFinite(parseNumericValue(safeRow.POWER_FACTOR))) {
    const powerFactor = deriveRatioMetric(
      safeRow,
      "POWER_ACTIVE_SUM",
      "POWER_APPARENT_SUM",
      { clampMin: 0, clampMax: 1.2 }
    );
    if (powerFactor.value) derived.POWER_FACTOR = powerFactor.value;
    if (powerFactor.min) derived.POWER_FACTOR_Min = powerFactor.min;
    if (powerFactor.max) derived.POWER_FACTOR_Max = powerFactor.max;
  }

  return derived;
}

function addThreePhaseMetrics(target, row, phasePrefix, averageKey, unbalanceKey) {
  const suffixes = ["", "_Min", "_Max"];
  suffixes.forEach((suffix) => {
    const phaseKeys = [1, 2, 3].map((phase) => `${phasePrefix}${phase}${suffix}`);
    const average = calculateAverageFromMetricKeys(row, phaseKeys);
    const unbalance = suffix === "" && phaseKeys.every((key) => Number.isFinite(parseNumericValue(row[key])))
      ? calculatePercentUnbalanceFromMetricKeys(row, phaseKeys)
      : Number.NaN;
    const averageTarget = `${averageKey}${suffix}`;
    const unbalanceTarget = `${unbalanceKey}${suffix}`;
    if (Number.isFinite(average) && !Number.isFinite(parseNumericValue(row[averageTarget]))) {
      target[averageTarget] = average.toFixed(2);
    }
    if (Number.isFinite(unbalance) && !Number.isFinite(parseNumericValue(row[unbalanceTarget]))) {
      target[unbalanceTarget] = unbalance.toFixed(2);
    }
  });
}
