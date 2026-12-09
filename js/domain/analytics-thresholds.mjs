import { TRANSFORMER_SENSOR_LIMITS } from "../config/report-config.mjs";

export function getAnalyticsThresholds(metric, tolerance, voltageClass = "") {
  const key = String(metric?.key || "");
  const unit = String(metric?.unit || "").trim();
  const line = (value, label, level = "critical") => ({ value, label, level });
  if (key === "TX_PRESSURE") {
    const normalized = unit.toLowerCase();
    const scale = ["mbar", "millibar", "millibars"].includes(normalized) ? 1 : normalized === "bar" ? 0.001 : null;
    if (scale === null) return [];
    return [line(TRANSFORMER_SENSOR_LIMITS.TX_PRESSURE.warning * scale, "Pressure alert", "warning"), line(TRANSFORMER_SENSOR_LIMITS.TX_PRESSURE.critical * scale, "Pressure critical")];
  }
  if (key === "TX_TEMPERATURE") {
    if (!/^(?:°c|degc|c|celsius)$/i.test(unit)) return [];
    return [line(TRANSFORMER_SENSOR_LIMITS.TX_TEMPERATURE.warning, "Temperature alert", "warning"), line(TRANSFORMER_SENSOR_LIMITS.TX_TEMPERATURE.critical, "Temperature critical")];
  }
  if (key === "V_AVG") {
    if (!voltageClass || !Number.isFinite(tolerance?.min) || !Number.isFinite(tolerance?.max)) return [];
    return [line(tolerance.min, `${voltageClass} lower limit`), line(tolerance.max, `${voltageClass} upper limit`)];
  }
  if (key === "POWER_FACTOR") return Number.isFinite(tolerance?.min) ? [line(tolerance.min, "Minimum power factor")] : [];
  if (["V_UNBALANCE", "A_UNBALANCE"].includes(key)) return Number.isFinite(tolerance?.max)
    ? [line(tolerance.max * 0.75, "Unbalance alert", "warning"), line(tolerance.max, "Unbalance limit")] : [];
  if (["LOAD_PERCENT", "TOP_OIL_TEMPERATURE", "WINDING_TEMPERATURE"].includes(key) && Number.isFinite(tolerance?.min) && Number.isFinite(tolerance?.max)) {
    return [line(tolerance.min, "Lower limit"), line(tolerance.max, "Upper limit")];
  }
  return [];
}
