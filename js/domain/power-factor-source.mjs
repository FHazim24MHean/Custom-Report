const preference = ["L1", "L2", "L3", "SUM13", "SUM14", "SUM", "TOTAL"];
const DAY_MS = 86400000;

export async function fetchPowerFactorByPriority(specs, expectedTimes, fetchChannel) {
  const ordered = [...specs].sort((a, b) => {
    const rank = (phase) => { const index = preference.indexOf(String(phase || "").toUpperCase()); return index < 0 ? preference.length : index; };
    return rank(a.phase) - rank(b.phase);
  });
  let remaining = [...expectedTimes];
  const selected = [], errors = [];
  for (const spec of ordered) {
    if (!remaining.length) break;
    try {
      const requested = new Set(remaining);
      const readings = choosePowerFactorReadings(await fetchChannel(spec, remaining)).filter((item) => requested.has(Date.parse(item.capturedAt)));
      selected.push(...readings);
      const present = new Set(readings.map((item) => Date.parse(item.capturedAt)));
      remaining = remaining.filter((time) => !present.has(time));
    } catch (error) {
      if (error?.name === "AbortError") throw error;
      errors.push(error);
    }
  }
  if (!selected.length && errors.length === ordered.length && errors.length) throw errors[0];
  return selected;
}

export function planPowerFactorSources(descriptions) {
  const sources = new Map();
  for (const description of descriptions || []) {
    if (String(description?.value || "").trim().toUpperCase() !== "COSPHI") continue;
    const phase = String(description.type || "").trim();
    const key = phase.toUpperCase();
    if (!sources.has(key)) sources.set(key, { value: description.value, type: phase, nativeTimebases: [] });
    const seconds = Number(description.timebase);
    if (Number.isInteger(seconds) && seconds > 0 && seconds < 86400 && 86400 % seconds === 0 && !sources.get(key).nativeTimebases.includes(seconds)) sources.get(key).nativeTimebases.push(seconds);
  }
  for (const source of sources.values()) source.nativeTimebases.sort((a, b) => a === 900 ? -1 : b === 900 ? 1 : a - b);
  return [...sources.values()];
}

export function batchPowerFactorDays(times, maxDays = 7) {
  const dates = [...new Set(times)].filter(Number.isFinite).sort((a, b) => a - b);
  const batches = [];
  for (const day of dates) {
    const batch = batches[batches.length - 1];
    if (!batch || batch.length >= maxDays || day !== batch[batch.length - 1] + DAY_MS) batches.push([day]);
    else batch.push(day);
  }
  return batches;
}

export async function fetchPowerFactorBatch(days, request) {
  try {
    return { readings: await request(days), errors: [] };
  } catch (error) {
    if (error?.name === "AbortError") throw error;
    if (days.length < 2 || !/\((?:413|500|502|503|504)\)/.test(String(error?.message || ""))) return { readings: [], errors: [error] };
    const middle = Math.floor(days.length / 2);
    const first = await fetchPowerFactorBatch(days.slice(0, middle), request);
    const second = await fetchPowerFactorBatch(days.slice(middle), request);
    return { readings: [...first.readings, ...second.readings], errors: [...first.errors, ...second.errors] };
  }
}

export async function withPowerFactorNativeFallback(primary, fallback, expectedTimes = []) {
  let valid = [];
  try {
    const readings = await primary();
    valid = choosePowerFactorReadings(readings);
    const present = new Set(valid.map((reading) => Date.parse(reading.capturedAt)));
    if (valid.length && expectedTimes.every((time) => present.has(time))) return valid;
  } catch (error) {
    if (error?.name === "AbortError") throw error;
  }
  try {
    const present = new Set(valid.map((reading) => Date.parse(reading.capturedAt)));
    const native = choosePowerFactorReadings(await fallback(expectedTimes.filter((time) => !present.has(time))));
    return [...valid, ...native.filter((reading) => !present.has(Date.parse(reading.capturedAt)))];
  } catch (error) {
    if (error?.name === "AbortError" || !valid.length) throw error;
    console.warn("Power factor native-interval fallback failed; using available daily readings:", error);
    return valid;
  }
}

export function choosePowerFactorReadings(readings) {
  const other = [];
  const chosen = new Map();
  for (const reading of readings || []) {
    if (reading.powerFactorPhase === undefined) { other.push(reading); continue; }
    const raw = reading.metrics?.POWER_FACTOR;
    const value = raw === null || raw === undefined || String(raw).trim() === "" ? NaN : Number(raw);
    if (!Number.isFinite(value) || value === 0) continue;
    const phase = String(reading.powerFactorPhase || "").toUpperCase();
    const rank = preference.indexOf(phase);
    const priority = rank < 0 ? preference.length : rank;
    const key = `${reading.deviceId}\u0000${reading.capturedAt}`;
    if (!chosen.has(key) || priority < chosen.get(key).priority) chosen.set(key, { priority, reading });
  }
  return [...other, ...Array.from(chosen.values(), (item) => item.reading)];
}
