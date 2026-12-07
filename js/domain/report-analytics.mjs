const STATUS_ORDER = ["pass", "warning", "fail", "unavailable"];
const MALAYSIA_OFFSET_MS = 8 * 60 * 60 * 1000;

export function buildAnalyticsSummary(records = [], events = [], options = {}) {
  const safeRecords = Array.isArray(records) ? records : [];
  const safeEvents = Array.isArray(events) ? events : [];
  const scopeKey = String(options?.scopeKey || "all").trim() || "all";
  const filteredRecords = safeRecords.filter((record) => matchesScope(record, scopeKey));
  const filteredEvents = safeEvents.filter((event) => matchesScope(event, scopeKey));

  return {
    scopeKey,
    recordCount: filteredRecords.length,
    deviceCount: countUnique(filteredRecords.map((record) => record?.deviceId)),
    compliantCount: filteredRecords.filter((record) => getRowStatus(record) === "pass").length,
    warningCount: filteredRecords.filter((record) => getRowStatus(record) === "warning").length,
    failedCount: filteredRecords.filter((record) => getRowStatus(record) === "fail").length,
    unavailableCount: filteredRecords.filter((record) => getRowStatus(record) === "unavailable").length,
    complianceRate: calculateComplianceRate(filteredRecords),
    eventCount: filteredEvents.length,
    groups: buildGroupSummaries(filteredRecords, filteredEvents),
    metrics: buildMetricSummaries(filteredRecords),
  };
}

export function getAnalyticsScopeOptions(records = []) {
  const options = new Map();
  (Array.isArray(records) ? records : []).forEach((record) => {
    const groupType = String(record?.groupType || "").trim();
    const groupName = String(record?.groupName || "").trim();
    if (!groupType || !groupName) return;
    const key = buildScopeKey(groupType, groupName);
    options.set(key, {
      key,
      groupType,
      groupName,
      label: `${formatGroupType(groupType)}: ${groupName}`,
    });
  });
  return Array.from(options.values()).sort(
    (left, right) =>
      left.groupType.localeCompare(right.groupType) || left.groupName.localeCompare(right.groupName)
  );
}

export function buildScopeKey(groupType, groupName) {
  return `${String(groupType || "").trim()}::${String(groupName || "").trim()}`;
}

export function buildParameterTrend(samples = []) {
  const normalized = (Array.isArray(samples) ? samples : [])
    .map(normalizeTrendSample)
    .filter((sample) => sample.timestamp > 0 && Number.isFinite(sample.value))
    .sort((left, right) => left.timestamp - right.timestamp);

  if (!normalized.length) {
    return {
      sampleCount: 0,
      annual: { year: null, points: emptyAnnualPoints() },
      monthlyComparison: { current: null, previous: null, days: [] },
    };
  }

  const latestDate = new Date(normalized[normalized.length - 1].timestamp);
  const latestYear = latestDate.getUTCFullYear();
  const latestMonth = latestDate.getUTCMonth();
  const previousMonthDate = new Date(Date.UTC(latestYear, latestMonth - 1, 1));
  const annualMonths = Array.from(
    { length: 12 },
    (_, index) => new Date(Date.UTC(latestYear, latestMonth - 11 + index, 1))
  );
  const annualMonthIndexes = new Map(
    annualMonths.map((date, index) => [`${date.getUTCFullYear()}-${date.getUTCMonth()}`, index])
  );
  const annualBuckets = annualMonths.map(() => []);
  const currentBuckets = Array.from({ length: daysInMonth(latestYear, latestMonth) }, () => []);
  const previousYear = previousMonthDate.getUTCFullYear();
  const previousMonth = previousMonthDate.getUTCMonth();
  const previousBuckets = Array.from({ length: daysInMonth(previousYear, previousMonth) }, () => []);

  normalized.forEach((sample) => {
    const date = new Date(sample.timestamp);
    const annualIndex = annualMonthIndexes.get(`${date.getUTCFullYear()}-${date.getUTCMonth()}`);
    if (Number.isInteger(annualIndex)) annualBuckets[annualIndex].push(sample.value);
    if (date.getUTCFullYear() === latestYear && date.getUTCMonth() === latestMonth) {
      currentBuckets[date.getUTCDate() - 1].push(sample.value);
    }
    if (date.getUTCFullYear() === previousYear && date.getUTCMonth() === previousMonth) {
      previousBuckets[date.getUTCDate() - 1].push(sample.value);
    }
  });

  const currentPoints = summarizeDayBuckets(currentBuckets);
  const previousPoints = summarizeDayBuckets(previousBuckets);
  return {
    sampleCount: normalized.length,
    annual: {
      year: latestYear,
      label: `${monthLabel(annualMonths[0].getUTCFullYear(), annualMonths[0].getUTCMonth(), "long")} - ${monthLabel(latestYear, latestMonth, "long")}`,
      points: annualBuckets.map((values, index) => ({
        year: annualMonths[index].getUTCFullYear(),
        month: annualMonths[index].getUTCMonth(),
        label: monthYearShortLabel(annualMonths[index]),
        ...summarizeValues(values),
      })),
    },
    monthlyComparison: {
      current: {
        year: latestYear,
        month: latestMonth,
        label: monthLabel(latestYear, latestMonth, "long"),
        points: currentPoints,
      },
      previous: {
        year: previousYear,
        month: previousMonth,
        label: monthLabel(previousYear, previousMonth, "long"),
        points: previousPoints,
      },
      days: Array.from(
        { length: Math.max(currentPoints.length, previousPoints.length) },
        (_, index) => index + 1
      ),
    },
  };
}

export function getParameterTrendRangeBounds(range, startDate = "", endDate = "", now = new Date()) {
  const malaysiaNow = new Date(now.getTime() + MALAYSIA_OFFSET_MS);
  const today = new Date(Date.UTC(malaysiaNow.getUTCFullYear(), malaysiaNow.getUTCMonth(), malaysiaNow.getUTCDate()));
  let start = new Date(today);
  let end = new Date(today);
  if (range === "custom") {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) return null;
    start = new Date(`${startDate}T00:00:00Z`);
    end = new Date(`${endDate}T00:00:00Z`);
  } else if (range === "yesterday") {
    start.setUTCDate(start.getUTCDate() - 1);
    end = new Date(start);
  } else if (range === "thismonth") {
    start.setUTCDate(1);
  } else if (range === "lastmonth") {
    start = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1));
    end = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 0));
  } else if (range === "last6") {
    const originalDay = start.getUTCDate();
    start.setUTCDate(1);
    start.setUTCMonth(start.getUTCMonth() - 6);
    const lastDay = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0)).getUTCDate();
    start.setUTCDate(Math.min(originalDay, lastDay));
  } else if (range === "lastyear") {
    start = new Date(Date.UTC(today.getUTCFullYear() - 1, 0, 1));
    end = new Date(Date.UTC(today.getUTCFullYear(), 0, 1));
  } else if (Object.hasOwn({ last7: 7, last30: 30, last365: 365 }, range)) {
    start.setUTCDate(start.getUTCDate() - { last7: 7, last30: 30, last365: 365 }[range]);
  } else if (range !== "today") {
    return null;
  }
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) return null;
  const dateKey = (date) => `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
  if (range === "custom" && (dateKey(start) !== startDate || dateKey(end) !== endDate)) return null;
  return { startDate: dateKey(start), endDate: dateKey(end) };
}

export function buildRangedParameterTrend(samples = [], bounds, interval = "auto") {
  if (!bounds) return null;
  const start = new Date(`${bounds.startDate}T00:00:00Z`);
  const end = new Date(`${bounds.endDate}T23:59:59.999Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) return null;
  const dayNumber = (date) => Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) / 86400000;
  const days = dayNumber(end) - dayNumber(start) + 1;
  const granularity = ["hour", "day", "month"].includes(interval) ? interval : days === 1 ? "hour" : days <= 31 ? "day" : days <= 120 ? "week" : days <= 1096 ? "month" : "year";
  if (granularity === "hour" && days > 31) return null;
  const starts = [];
  if (granularity === "hour") {
    for (let day = 0; day < days; day += 1) {
      for (let hour = 0; hour < 24; hour += 1) starts.push(new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate() + day, hour)));
    }
  } else {
    const cursor = new Date(start);
    if (granularity === "month") cursor.setUTCDate(1);
    if (granularity === "year") cursor.setUTCMonth(0, 1);
    while (cursor <= end) {
      starts.push(new Date(cursor));
      if (granularity === "day") cursor.setUTCDate(cursor.getUTCDate() + 1);
      else if (granularity === "week") cursor.setUTCDate(cursor.getUTCDate() + 7);
      else if (granularity === "month") cursor.setUTCMonth(cursor.getUTCMonth() + 1);
      else cursor.setUTCFullYear(cursor.getUTCFullYear() + 1);
    }
  }
  const buckets = starts.map(() => []);
  const normalized = (Array.isArray(samples) ? samples : []).map(normalizeTrendSample)
    .filter((sample) => sample.timestamp >= start.getTime() && sample.timestamp <= end.getTime() && Number.isFinite(sample.value));
  normalized.forEach((sample) => {
    const date = new Date(sample.timestamp);
    let index;
    if (granularity === "hour") index = (dayNumber(date) - dayNumber(start)) * 24 + date.getUTCHours();
    else if (granularity === "day") index = dayNumber(date) - dayNumber(start);
    else if (granularity === "week") index = Math.floor((dayNumber(date) - dayNumber(start)) / 7);
    else if (granularity === "month") index = (date.getUTCFullYear() - starts[0].getUTCFullYear()) * 12 + date.getUTCMonth() - starts[0].getUTCMonth();
    else index = date.getUTCFullYear() - starts[0].getUTCFullYear();
    if (buckets[index]) buckets[index].push(sample.value);
  });
  const label = (date) => granularity === "hour" ? `${days > 1 ? `${date.getUTCDate()} ${date.toLocaleString("en", { month: "short", timeZone: "UTC" })} ` : ""}${String(date.getUTCHours()).padStart(2, "0")}:00`
    : granularity === "year" ? String(date.getUTCFullYear())
      : granularity === "month" ? monthYearShortLabel(date)
        : `${date.getUTCDate()} ${date.toLocaleString("en", { month: "short", timeZone: "UTC" })}`;
  return {
    granularity,
    sampleCount: normalized.length,
    points: starts.map((date, index) => ({ label: label(date), ...summarizeValues(buckets[index]) })),
  };
}

export function buildPeriodComparison(samples = [], options = {}) {
  const granularity = normalizeComparisonGranularity(options.granularity);
  const primary = parseComparisonPeriod(granularity, options.primaryPeriod);
  const comparison = parseComparisonPeriod(granularity, options.comparisonPeriod);
  const bucketCount = getComparisonBucketCount(granularity, primary);
  const comparisonBucketCount = getComparisonBucketCount(granularity, comparison);
  const totalBuckets = Math.max(bucketCount, comparisonBucketCount);
  const primaryBuckets = Array.from({ length: bucketCount }, () => []);
  const comparisonBuckets = Array.from({ length: comparisonBucketCount }, () => []);

  (Array.isArray(samples) ? samples : [])
    .map(normalizeTrendSample)
    .filter((sample) => sample.timestamp > 0 && Number.isFinite(sample.value))
    .forEach((sample) => {
      const date = new Date(sample.timestamp);
      const primaryIndex = getComparisonBucketIndex(date, granularity, primary);
      if (primaryIndex >= 0) primaryBuckets[primaryIndex].push(sample.value);
      const comparisonIndex = getComparisonBucketIndex(date, granularity, comparison);
      if (comparisonIndex >= 0) comparisonBuckets[comparisonIndex].push(sample.value);
    });

  return {
    granularity,
    xLabels: buildComparisonLabels(granularity, totalBuckets),
    primary: buildComparisonSeries(primary, primaryBuckets),
    comparison: buildComparisonSeries(comparison, comparisonBuckets),
  };
}

export function getComparisonPeriodBounds(granularity, periodValue) {
  const safeGranularity = normalizeComparisonGranularity(granularity);
  const period = parseComparisonPeriod(safeGranularity, periodValue);
  if (!period) return null;

  if (safeGranularity === "day") {
    return { startDate: period.value, endDate: period.value };
  }
  if (safeGranularity === "month") {
    return {
      startDate: `${period.year}-${String(period.month + 1).padStart(2, "0")}-01`,
      endDate: `${period.year}-${String(period.month + 1).padStart(2, "0")}-${String(daysInMonth(period.year, period.month)).padStart(2, "0")}`,
    };
  }
  return {
    startDate: `${period.year}-01-01`,
    endDate: `${period.year}-12-31`,
  };
}

export function getDefaultComparisonPeriods(samples = [], granularity = "month") {
  const safeGranularity = normalizeComparisonGranularity(granularity);
  const normalized = (Array.isArray(samples) ? samples : [])
    .map(normalizeTrendSample)
    .filter((sample) => sample.timestamp > 0)
    .sort((left, right) => left.timestamp - right.timestamp);
  const latest = normalized.length
    ? new Date(normalized[normalized.length - 1].timestamp)
    : new Date(Date.now() + MALAYSIA_OFFSET_MS);
  const previous = new Date(latest.getTime());

  if (safeGranularity === "day") previous.setUTCDate(previous.getUTCDate() - 1);
  if (safeGranularity === "month") previous.setUTCMonth(previous.getUTCMonth() - 1, 1);
  if (safeGranularity === "year") previous.setUTCFullYear(previous.getUTCFullYear() - 1);

  return {
    primaryPeriod: formatComparisonPeriod(safeGranularity, latest),
    comparisonPeriod: formatComparisonPeriod(safeGranularity, previous),
  };
}

export function buildComplianceHeatmap(records = [], options = {}) {
  const scopeKey = String(options?.scopeKey || "all").trim() || "all";
  const maxDays = Math.max(1, Number.parseInt(options?.maxDays, 10) || 31);
  const normalized = (Array.isArray(records) ? records : [])
    .filter((record) => matchesScope(record, scopeKey))
    .map((record) => ({ ...record, dateKey: normalizeDateKey(record?.capturedAt || record?.date) }))
    .filter((record) => record.dateKey && String(record?.deviceId || "").trim());
  const dates = Array.from(new Set(normalized.map((record) => record.dateKey)))
    .sort()
    .slice(-maxDays);
  const dateSet = new Set(dates);
  const devices = new Map();

  normalized.forEach((record) => {
    if (!dateSet.has(record.dateKey)) return;
    const deviceId = String(record.deviceId).trim();
    if (!devices.has(deviceId)) {
      devices.set(deviceId, {
        deviceId,
        deviceName: String(record?.deviceName || deviceId),
        groupName: String(record?.groupName || "Unassigned"),
        statusesByDate: new Map(),
      });
    }
    const device = devices.get(deviceId);
    const statuses = device.statusesByDate.get(record.dateKey) || [];
    statuses.push(getRowStatus(record));
    device.statusesByDate.set(record.dateKey, statuses);
  });

  const rows = Array.from(devices.values())
    .map((device) => ({
      deviceId: device.deviceId,
      deviceName: device.deviceName,
      groupName: device.groupName,
      statuses: dates.map((date) => combineStatuses(device.statusesByDate.get(date) || [])),
    }))
    .sort((left, right) => left.deviceName.localeCompare(right.deviceName, undefined, { numeric: true }));

  return { dates, rows };
}

export function buildDeviceRankings(records = [], options = {}) {
  const scopeKey = String(options?.scopeKey || "all").trim() || "all";
  const devices = new Map();
  (Array.isArray(records) ? records : [])
    .filter((record) => matchesScope(record, scopeKey))
    .forEach((record) => {
      const deviceId = String(record?.deviceId || "").trim();
      if (!deviceId) return;
      if (!devices.has(deviceId)) {
        devices.set(deviceId, {
          deviceId,
          deviceName: String(record?.deviceName || deviceId),
          groupName: String(record?.groupName || "Unassigned"),
          pass: 0,
          warning: 0,
          fail: 0,
          unavailable: 0,
        });
      }
      devices.get(deviceId)[getRowStatus(record)] += 1;
    });

  return Array.from(devices.values())
    .map((device) => {
      const evaluated = device.pass + device.warning + device.fail;
      return {
        ...device,
        evaluated,
        total: evaluated + device.unavailable,
        complianceRate: evaluated
          ? roundPercent(((device.pass + device.warning) / evaluated) * 100)
          : null,
        performanceScore: evaluated
          ? roundPercent(((device.pass + device.warning * 0.5) / evaluated) * 100)
          : null,
      };
    })
    .sort(
      (left, right) =>
        (left.performanceScore ?? 101) - (right.performanceScore ?? 101) ||
        right.fail - left.fail ||
        left.deviceName.localeCompare(right.deviceName, undefined, { numeric: true })
    );
}

export function buildPowerQualityTimeline(events = [], options = {}) {
  const scopeKey = String(options?.scopeKey || "all").trim() || "all";
  const maxDays = Math.max(1, Number.parseInt(options?.maxDays, 10) || 31);
  const normalized = (Array.isArray(events) ? events : [])
    .filter((event) => matchesScope(event, scopeKey))
    .map((event) => ({
      ...event,
      dateKey: normalizeDateKey(event?.capturedAt || event?.date),
      eventType: String(event?.eventType || "Other").trim() || "Other",
    }))
    .filter((event) => event.dateKey);
  const suppliedDates = (Array.isArray(options?.dates) ? options.dates : [])
    .map(normalizeDateKey)
    .filter(Boolean);
  const dates = Array.from(new Set([...suppliedDates, ...normalized.map((event) => event.dateKey)]))
    .sort()
    .slice(-maxDays);
  const dateSet = new Set(dates);
  const typeTotals = new Map();
  const dayBuckets = new Map(dates.map((date) => [date, new Map()]));

  normalized.forEach((event) => {
    if (!dateSet.has(event.dateKey)) return;
    const day = dayBuckets.get(event.dateKey);
    day.set(event.eventType, (day.get(event.eventType) || 0) + 1);
    typeTotals.set(event.eventType, (typeTotals.get(event.eventType) || 0) + 1);
  });

  const types = Array.from(typeTotals.entries())
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .map(([type, count]) => ({ type, count }));
  const days = dates.map((date) => {
    const counts = Object.fromEntries(dayBuckets.get(date) || []);
    return {
      date,
      counts,
      total: Object.values(counts).reduce((sum, count) => sum + count, 0),
    };
  });

  return {
    types,
    days,
    total: days.reduce((sum, day) => sum + day.total, 0),
    maxDailyTotal: Math.max(0, ...days.map((day) => day.total)),
  };
}

export function buildHourlyLoadProfile(samples = []) {
  const normalized = (Array.isArray(samples) ? samples : [])
    .map(normalizeTrendSample)
    .filter((sample) => sample.timestamp > 0 && Number.isFinite(sample.value))
    .sort((left, right) => left.timestamp - right.timestamp);
  const emptyHours = () => Array.from({ length: 24 }, (_, hour) => ({
    hour,
    average: null,
    min: null,
    max: null,
    count: 0,
    latest: null,
    previous: null,
  }));
  if (!normalized.length) {
    return { sampleCount: 0, latestDate: "", previousDate: "", hours: emptyHours() };
  }

  const latestTimestamp = normalized[normalized.length - 1].timestamp;
  const latestDate = normalizeDateKey(new Date(latestTimestamp));
  const previousDateObject = new Date(`${latestDate}T00:00:00Z`);
  previousDateObject.setUTCDate(previousDateObject.getUTCDate() - 1);
  const previousDate = normalizeDateKey(previousDateObject);
  const allBuckets = Array.from({ length: 24 }, () => []);
  const latestBuckets = Array.from({ length: 24 }, () => []);
  const previousBuckets = Array.from({ length: 24 }, () => []);

  normalized.forEach((sample) => {
    const date = new Date(sample.timestamp);
    const hour = date.getUTCHours();
    const dateKey = normalizeDateKey(date);
    allBuckets[hour].push(sample.value);
    if (dateKey === latestDate) latestBuckets[hour].push(sample.value);
    if (dateKey === previousDate) previousBuckets[hour].push(sample.value);
  });

  return {
    sampleCount: normalized.length,
    latestDate,
    previousDate,
    hours: allBuckets.map((values, hour) => ({
      hour,
      ...summarizeValues(values),
      latest: summarizeValues(latestBuckets[hour]).average,
      previous: summarizeValues(previousBuckets[hour]).average,
    })),
  };
}

export function getRowStatus(record) {
  const statuses = Object.values(record?.metricStatuses || {}).map(normalizeStatus);
  if (statuses.includes("fail")) return "fail";
  if (statuses.includes("warning")) return "warning";
  if (statuses.includes("pass")) return "pass";
  return "unavailable";
}

function matchesScope(item, scopeKey) {
  if (scopeKey === "all") return true;
  return buildScopeKey(item?.groupType, item?.groupName) === scopeKey;
}

function buildGroupSummaries(records, events) {
  const groups = new Map();
  records.forEach((record) => {
    const groupType = String(record?.groupType || "unassigned").trim() || "unassigned";
    const groupName = String(record?.groupName || "Unassigned").trim() || "Unassigned";
    const key = buildScopeKey(groupType, groupName);
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        groupType,
        groupName,
        records: [],
        eventCount: 0,
      });
    }
    groups.get(key).records.push(record);
  });

  events.forEach((event) => {
    const key = buildScopeKey(event?.groupType, event?.groupName);
    if (groups.has(key)) groups.get(key).eventCount += 1;
  });

  return Array.from(groups.values())
    .map((group) => ({
      key: group.key,
      groupType: group.groupType,
      groupName: group.groupName,
      deviceCount: countUnique(group.records.map((record) => record?.deviceId)),
      recordCount: group.records.length,
      compliantCount: group.records.filter((record) => getRowStatus(record) === "pass").length,
      warningCount: group.records.filter((record) => getRowStatus(record) === "warning").length,
      failedCount: group.records.filter((record) => getRowStatus(record) === "fail").length,
      complianceRate: calculateComplianceRate(group.records),
      eventCount: group.eventCount,
    }))
    .sort(
      (left, right) =>
        left.groupType.localeCompare(right.groupType) || left.groupName.localeCompare(right.groupName)
    );
}

function buildMetricSummaries(records) {
  const metrics = new Map();
  records.forEach((record) => {
    Object.entries(record?.metricStatuses || {}).forEach(([metric, rawStatus]) => {
      const status = normalizeStatus(rawStatus);
      if (!metrics.has(metric)) {
        metrics.set(metric, {
          metric,
          pass: 0,
          warning: 0,
          fail: 0,
          unavailable: 0,
        });
      }
      metrics.get(metric)[status] += 1;
    });
  });

  return Array.from(metrics.values())
    .map((metric) => {
      const evaluated = metric.pass + metric.warning + metric.fail;
      return {
        ...metric,
        evaluated,
        complianceRate: evaluated ? roundPercent(((metric.pass + metric.warning) / evaluated) * 100) : null,
      };
    })
    .sort((left, right) => right.fail - left.fail || left.metric.localeCompare(right.metric));
}

function calculateComplianceRate(records) {
  const evaluated = records.filter((record) => getRowStatus(record) !== "unavailable");
  if (!evaluated.length) return null;
  const compliant = evaluated.filter((record) => {
    const status = getRowStatus(record);
    return status === "pass" || status === "warning";
  }).length;
  return roundPercent((compliant / evaluated.length) * 100);
}

function normalizeStatus(value) {
  const status = String(value || "").trim().toLowerCase();
  return STATUS_ORDER.includes(status) ? status : "unavailable";
}

function normalizeTrendSample(sample) {
  const rawTimestamp = String(sample?.capturedAt || "").trim().replace(" ", "T");
  const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(rawTimestamp);
  const timestamp = new Date(hasZone ? rawTimestamp : `${rawTimestamp}Z`).getTime() + (hasZone ? MALAYSIA_OFFSET_MS : 0);
  const value = Number(sample?.value);
  return {
    timestamp: Number.isFinite(timestamp) ? timestamp : 0,
    value: Number.isFinite(value) ? value : Number.NaN,
  };
}

function normalizeDateKey(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return `${value.getUTCFullYear()}-${String(value.getUTCMonth() + 1).padStart(2, "0")}-${String(value.getUTCDate()).padStart(2, "0")}`;
  }
  const text = String(value || "").trim();
  const normalized = text.replace(" ", "T");
  const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized);
  const match = text.match(/^(\d{4}-\d{2}-\d{2})/);
  if (match && !hasZone) return match[1];
  const date = new Date(new Date(normalized).getTime() + MALAYSIA_OFFSET_MS);
  return Number.isNaN(date.getTime()) ? "" : normalizeDateKey(date);
}

function combineStatuses(statuses) {
  const normalized = statuses.map(normalizeStatus);
  if (normalized.includes("fail")) return "fail";
  if (normalized.includes("warning")) return "warning";
  if (normalized.includes("pass")) return "pass";
  return "unavailable";
}

function emptyAnnualPoints() {
  return Array.from({ length: 12 }, (_, month) => ({
    month,
    label: monthLabel(2000, month, "short"),
    average: null,
    min: null,
    max: null,
    count: 0,
  }));
}

function summarizeDayBuckets(buckets) {
  return buckets.map((values, index) => ({ day: index + 1, ...summarizeValues(values) }));
}

function summarizeValues(values) {
  const numeric = values.filter(Number.isFinite);
  if (!numeric.length) return { average: null, min: null, max: null, count: 0 };
  const total = numeric.reduce((sum, value) => sum + value, 0);
  return {
    average: round(total / numeric.length, 4),
    min: round(Math.min(...numeric), 4),
    max: round(Math.max(...numeric), 4),
    count: numeric.length,
  };
}

function normalizeComparisonGranularity(value) {
  const safeValue = String(value || "").trim().toLowerCase();
  return ["day", "month", "year"].includes(safeValue) ? safeValue : "month";
}

function parseComparisonPeriod(granularity, value) {
  const text = String(value || "").trim();
  let match;
  if (granularity === "day") {
    match = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  } else if (granularity === "month") {
    match = text.match(/^(\d{4})-(\d{2})$/);
  } else {
    match = text.match(/^(\d{4})$/);
  }
  if (!match) return null;

  const year = Number(match[1]);
  const month = granularity === "year" ? 0 : Number(match[2]) - 1;
  const day = granularity === "day" ? Number(match[3]) : 1;
  const date = new Date(Date.UTC(year, month, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return {
    year,
    month,
    day,
    value: text,
    label: formatComparisonPeriodLabel(granularity, date),
  };
}

function getComparisonBucketCount(granularity, period) {
  if (!period) return 0;
  if (granularity === "day") return 24;
  if (granularity === "month") return daysInMonth(period.year, period.month);
  return 12;
}

function getComparisonBucketIndex(date, granularity, period) {
  if (!period || !(date instanceof Date) || Number.isNaN(date.getTime())) return -1;
  if (date.getUTCFullYear() !== period.year) return -1;
  if (granularity === "year") return date.getUTCMonth();
  if (date.getUTCMonth() !== period.month) return -1;
  if (granularity === "month") return date.getUTCDate() - 1;
  return date.getUTCDate() === period.day ? date.getUTCHours() : -1;
}

function buildComparisonLabels(granularity, count) {
  if (granularity === "day") {
    return Array.from({ length: count }, (_, index) => `${String(index).padStart(2, "0")}:00`);
  }
  if (granularity === "month") {
    return Array.from({ length: count }, (_, index) => String(index + 1));
  }
  return Array.from({ length: count }, (_, index) =>
    new Intl.DateTimeFormat("en-MY", { month: "short", timeZone: "UTC" }).format(new Date(Date.UTC(2000, index, 1)))
  );
}

function buildComparisonSeries(period, buckets) {
  if (!period) return null;
  const points = buckets.map((values, index) => ({ index, ...summarizeValues(values) }));
  return {
    ...period,
    points,
    sampleCount: points.reduce((total, point) => total + point.count, 0),
  };
}

function formatComparisonPeriod(granularity, date) {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  if (granularity === "day") return `${year}-${month}-${day}`;
  if (granularity === "month") return `${year}-${month}`;
  return String(year);
}

function formatComparisonPeriodLabel(granularity, date) {
  if (granularity === "day") {
    return new Intl.DateTimeFormat("en-MY", {
      day: "2-digit",
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    }).format(date);
  }
  if (granularity === "month") {
    return new Intl.DateTimeFormat("en-MY", { month: "long", year: "numeric", timeZone: "UTC" }).format(date);
  }
  return String(date.getUTCFullYear());
}

function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
}

function monthLabel(year, month, length) {
  return new Intl.DateTimeFormat("en-MY", { month: length, year: length === "long" ? "numeric" : undefined, timeZone: "UTC" })
    .format(new Date(Date.UTC(year, month, 1)));
}

function monthYearShortLabel(date) {
  const month = new Intl.DateTimeFormat("en-MY", { month: "short", timeZone: "UTC" }).format(date);
  return `${month} ${String(date.getUTCFullYear()).slice(-2)}`;
}

function round(value, decimals) {
  const scale = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * scale) / scale;
}

function countUnique(values) {
  return new Set(values.map((value) => String(value || "").trim()).filter(Boolean)).size;
}

function roundPercent(value) {
  return Number(value.toFixed(1));
}

function formatGroupType(groupType) {
  return groupType === "main-intake" ? "Main Intake" : groupType === "substation" ? "Substation" : "Group";
}
