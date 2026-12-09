export const MALAYSIA_TIME_ZONE = "Asia/Kuala_Lumpur";
const MALAYSIA_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function localDateKey(instant) {
  return new Date(instant.getTime() + MALAYSIA_OFFSET_MS).toISOString().slice(0, 10);
}

function localDayStart(dateKey) {
  return new Date(`${dateKey}T00:00:00Z`).getTime() - MALAYSIA_OFFSET_MS;
}

function token(instantMs) {
  return `UTCSEC_${Math.floor(instantMs / 1000)}`;
}

export function malaysiaDailyWindow(range, startDate, endDate, now = new Date()) {
  const today = localDateKey(now);
  let first;
  let last;
  if (range === "custom" && startDate && endDate) {
    first = startDate;
    last = endDate;
  } else if (range === "today" || range === "yesterday") {
    last = range === "today" ? today : localDateKey(new Date(now.getTime() - DAY_MS));
    first = last;
  } else if (range === "thismonth" || range === "lastmonth") {
    const year = Number(today.slice(0, 4));
    const month = Number(today.slice(5, 7)) - (range === "lastmonth" ? 1 : 0);
    const monthStart = new Date(Date.UTC(year, month - 1, 1));
    const nextMonth = new Date(Date.UTC(year, month, 1));
    first = monthStart.toISOString().slice(0, 10);
    last = new Date(nextMonth.getTime() - DAY_MS).toISOString().slice(0, 10);
  } else if ({ last7: 7, last30: 30, last365: 365 }[range]) {
    last = today;
    first = localDateKey(new Date(now.getTime() - ({ last7: 7, last30: 30, last365: 365 }[range] - 1) * DAY_MS));
  } else if (range === "last6") {
    const day = Number(today.slice(8, 10));
    const year = Number(today.slice(0, 4));
    const month = Number(today.slice(5, 7));
    const targetMonth = new Date(Date.UTC(year, month - 7, 1));
    const finalDay = new Date(Date.UTC(year, month - 6, 0)).getUTCDate();
    targetMonth.setUTCDate(Math.min(day, finalDay));
    first = targetMonth.toISOString().slice(0, 10);
    last = today;
  } else if (range === "lastyear") {
    const year = Number(today.slice(0, 4)) - 1;
    first = `${year}-01-01`;
    last = `${year}-12-31`;
  } else {
    return null;
  }
  const start = localDayStart(first);
  const end = localDayStart(last) + DAY_MS - 1000;
  return { start: token(start), end: token(end) };
}

export function isMalaysiaMidnight(isoTime) {
  const instant = new Date(isoTime);
  return Number.isFinite(instant.getTime()) &&
    (instant.getTime() + MALAYSIA_OFFSET_MS) % DAY_MS === 0;
}

export function aggregateMalaysiaHourlyReadings(readings) {
  const groups = new Map();
  for (const reading of readings) {
    if (reading.powerFactorPhase !== undefined) {
      const raw = reading.metrics?.POWER_FACTOR;
      const value = raw === null || raw === undefined || String(raw).trim() === "" ? NaN : Number(raw);
      if (!Number.isFinite(value) || value === 0) continue;
    }
    const instant = new Date(reading.capturedAt);
    if (!Number.isFinite(instant.getTime())) continue;
    const day = localDateKey(instant);
    const key = `${reading.deviceId}\u0000${day}`;
    if (!groups.has(key)) {
      groups.set(key, { deviceId: reading.deviceId,
        capturedAt: new Date(localDayStart(day)).toISOString(), metrics: {}, sums: new Map() });
    }
    const group = groups.get(key);
    if (reading.powerFactorPhase !== undefined) group.powerFactorPhase = reading.powerFactorPhase;
    for (const [metric, value] of Object.entries(reading.metrics || {})) {
      if (metric.endsWith("_Min") || metric.endsWith("_Max")) {
        const number = Number(value);
        if (!Number.isFinite(number) || value === "") continue;
        const previous = Number(group.metrics[metric]);
        group.metrics[metric] = group.metrics[metric] === undefined ? number :
          metric.endsWith("_Min") ? Math.min(previous, number) : Math.max(previous, number);
      } else if (metric.endsWith("Unit") || metric === "V_BASIS") {
        group.metrics[metric] = value;
      } else {
        const number = Number(value);
        if (!Number.isFinite(number) || value === "") continue;
        const sum = group.sums.get(metric) || { total: 0, count: 0 };
        sum.total += number;
        sum.count += 1;
        group.sums.set(metric, sum);
      }
    }
  }
  return Array.from(groups.values()).map(({ sums, ...group }) => {
    for (const [metric, { total, count }] of sums) group.metrics[metric] = (total / count).toFixed(metric === "POWER_FACTOR" ? 6 : metric === "TX_PRESSURE" ? 3 : 2);
    for (const [metric, value] of Object.entries(group.metrics)) {
      if (metric.endsWith("_Min") || metric.endsWith("_Max")) group.metrics[metric] = value.toFixed(metric.startsWith("POWER_FACTOR_") ? 6 : metric.startsWith("TX_PRESSURE_") ? 3 : 2);
    }
    return group;
  });
}
