import test from "node:test";
import assert from "node:assert/strict";

import {
  buildAnalyticsSummary,
  buildComplianceHeatmap,
  buildDeviceRankings,
  buildHourlyLoadProfile,
  buildParameterTrend,
  buildRangedParameterTrend,
  buildPeriodComparison,
  buildPowerQualityTimeline,
  buildScopeKey,
  getAnalyticsScopeOptions,
  getComparisonPeriodBounds,
  getDefaultComparisonPeriods,
  getParameterTrendRangeBounds,
  getRowStatus,
} from "../js/domain/report-analytics.mjs";

const records = [
  {
    deviceId: "1",
    groupType: "substation",
    groupName: "SS1",
    metricStatuses: { Voltage: "pass", Load: "pass" },
  },
  {
    deviceId: "2",
    groupType: "substation",
    groupName: "SS1",
    metricStatuses: { Voltage: "warning", Load: "pass" },
  },
  {
    deviceId: "3",
    groupType: "main-intake",
    groupName: "MI1",
    metricStatuses: { Voltage: "fail", Load: "pass" },
  },
];

test("summarizes compliance and events across groups", () => {
  const summary = buildAnalyticsSummary(records, [
    { groupType: "substation", groupName: "SS1" },
    { groupType: "main-intake", groupName: "MI1" },
  ]);

  assert.equal(summary.deviceCount, 3);
  assert.equal(summary.compliantCount, 1);
  assert.equal(summary.warningCount, 1);
  assert.equal(summary.failedCount, 1);
  assert.equal(summary.complianceRate, 66.7);
  assert.equal(summary.eventCount, 2);
  assert.equal(summary.groups.length, 2);
  assert.equal(summary.metrics.find((metric) => metric.metric === "Voltage").fail, 1);
});

test("filters analytics by configured electrical group", () => {
  const scopeKey = buildScopeKey("substation", "SS1");
  const summary = buildAnalyticsSummary(records, [], { scopeKey });

  assert.equal(summary.deviceCount, 2);
  assert.equal(summary.failedCount, 0);
  assert.equal(summary.complianceRate, 100);
});

test("lists stable group filter options", () => {
  const options = getAnalyticsScopeOptions(records);
  assert.deepEqual(
    options.map((option) => option.label),
    ["Main Intake: MI1", "Substation: SS1"]
  );
});

test("a failed metric takes precedence over warning and pass", () => {
  assert.equal(getRowStatus({ metricStatuses: { A: "warning", B: "fail" } }), "fail");
  assert.equal(getRowStatus({ metricStatuses: {} }), "unavailable");
});

test("builds annual statistics and compares the latest two months", () => {
  const trend = buildParameterTrend([
    { capturedAt: "2026-01-05 00:00:00", value: 10 },
    { capturedAt: "2026-01-15 00:00:00", value: 20 },
    { capturedAt: "2026-09-01 00:00:00", value: 30 },
    { capturedAt: "2026-09-02 00:00:00", value: 40 },
    { capturedAt: "2026-10-01 00:00:00", value: 50 },
    { capturedAt: "2026-10-02 00:00:00", value: 60 },
  ]);

  assert.equal(trend.annual.year, 2026);
  assert.deepEqual(trend.annual.points[2], {
    year: 2026,
    month: 0,
    label: "Jan 26",
    average: 15,
    min: 10,
    max: 20,
    count: 2,
  });
  assert.equal(trend.annual.label, "November 2025 - October 2026");
  assert.equal(trend.monthlyComparison.current.label, "October 2026");
  assert.equal(trend.monthlyComparison.previous.label, "September 2026");
  assert.equal(trend.monthlyComparison.current.points[1].average, 60);
  assert.equal(trend.monthlyComparison.previous.points[1].average, 40);
});

test("returns empty trend points when parameter data is unavailable", () => {
  const trend = buildParameterTrend([{ capturedAt: "bad", value: "N/A" }]);
  assert.equal(trend.sampleCount, 0);
  assert.equal(trend.annual.points.length, 12);
  assert.equal(trend.monthlyComparison.current, null);
});

test("resolves trend presets and rejects invalid custom dates", () => {
  const now = new Date("2026-12-01T04:00:00Z");
  assert.deepEqual(getParameterTrendRangeBounds("last7", "", "", now), {
    startDate: "2026-11-24", endDate: "2026-12-01",
  });
  assert.deepEqual(getParameterTrendRangeBounds("lastmonth", "", "", now), {
    startDate: "2026-11-01", endDate: "2026-11-30",
  });
  assert.equal(getParameterTrendRangeBounds("custom", "2026-02-30", "2026-03-01", now), null);
  assert.equal(getParameterTrendRangeBounds("custom", "2026-12-02", "2026-12-01", now), null);
});

test("buckets selected trend dates and excludes readings outside the range", () => {
  const trend = buildRangedParameterTrend([
    { capturedAt: "2026-11-29 10:00:00", value: 10 },
    { capturedAt: "2026-11-30 10:00:00", value: 20 },
    { capturedAt: "2026-11-30 12:00:00", value: 40 },
    { capturedAt: "2026-12-01 10:00:00", value: 90 },
  ], { startDate: "2026-11-29", endDate: "2026-11-30" });
  assert.equal(trend.granularity, "day");
  assert.equal(trend.sampleCount, 3);
  assert.equal(trend.points[1].average, 30);
  assert.equal(trend.points[1].min, 20);
  assert.equal(trend.points[1].max, 40);
});

test("supports custom hourly, daily and monthly trend intervals", () => {
  const samples = [
    { capturedAt: "2026-11-30 10:00:00", value: 10 },
    { capturedAt: "2026-12-01 10:00:00", value: 30 },
  ];
  const bounds = { startDate: "2026-11-30", endDate: "2026-12-01" };
  const hours = buildRangedParameterTrend(samples, bounds, "hour");
  assert.equal(hours.points.length, 48);
  assert.equal(hours.points[10].average, 10);
  assert.equal(hours.points[34].average, 30);
  assert.notEqual(hours.points[10].label, hours.points[34].label);
  assert.equal(buildRangedParameterTrend(samples, bounds, "day").points.length, 2);
  assert.deepEqual(buildRangedParameterTrend(samples, bounds, "month").points.map((point) => point.average), [10, 30]);
  assert.equal(buildRangedParameterTrend([], { startDate: "2026-01-01", endDate: "2026-02-01" }, "hour"), null);
});

test("analytics buckets UTC instants and MYT wall times consistently in another timezone", () => {
  const previousTz = process.env.TZ;
  process.env.TZ = "America/New_York";
  try {
    const samples = [
      { capturedAt: "2026-12-06T15:59:59Z", value: 10 },
      { capturedAt: "2026-12-06T16:00:00Z", value: 20 },
      { capturedAt: "2026-12-07 00:30:00", value: 40 },
    ];
    const bounds = { startDate: "2026-12-07", endDate: "2026-12-07" };
    const trend = buildRangedParameterTrend(samples, bounds, "hour");
    assert.equal(trend.sampleCount, 2);
    assert.equal(trend.points[0].average, 30);
    const comparison = buildPeriodComparison(samples, { granularity: "day", primaryPeriod: "2026-12-07", comparisonPeriod: "2026-12-06" });
    assert.equal(comparison.primary.points[0].average, 30);
    assert.equal(comparison.comparison.points[23].average, 10);
    const profile = buildHourlyLoadProfile(samples);
    assert.equal(profile.latestDate, "2026-12-07");
    assert.equal(profile.hours[0].latest, 30);
    assert.deepEqual(getParameterTrendRangeBounds("today", "", "", new Date("2026-12-06T16:00:00Z")), { startDate: "2026-12-07", endDate: "2026-12-07" });
    assert.deepEqual(buildPowerQualityTimeline([{ capturedAt: "2026-12-06T16:00:00Z", eventType: "VoltageUnder" }]).days.map((day) => day.date), ["2026-12-07"]);
  } finally {
    if (previousTz === undefined) delete process.env.TZ;
    else process.env.TZ = previousTz;
  }
});

test("compares selected days using hourly buckets", () => {
  const comparison = buildPeriodComparison([
    { capturedAt: "2026-11-10 01:15:00", value: 10 },
    { capturedAt: "2026-11-10 01:45:00", value: 20 },
    { capturedAt: "2026-11-03 01:30:00", value: 30 },
  ], {
    granularity: "day",
    primaryPeriod: "2026-11-10",
    comparisonPeriod: "2026-11-03",
  });

  assert.equal(comparison.xLabels.length, 24);
  assert.equal(comparison.primary.points[1].average, 15);
  assert.equal(comparison.comparison.points[1].average, 30);
});

test("compares selected months and years with matching bucket shapes", () => {
  const samples = [
    { capturedAt: "2025-02-14 12:00:00", value: 40 },
    { capturedAt: "2026-02-14 12:00:00", value: 60 },
    { capturedAt: "2026-08-01 12:00:00", value: 80 },
  ];
  const monthComparison = buildPeriodComparison(samples, {
    granularity: "month",
    primaryPeriod: "2026-02",
    comparisonPeriod: "2025-02",
  });
  const yearComparison = buildPeriodComparison(samples, {
    granularity: "year",
    primaryPeriod: "2026",
    comparisonPeriod: "2025",
  });

  assert.equal(monthComparison.primary.points[13].average, 60);
  assert.equal(monthComparison.comparison.points[13].average, 40);
  assert.equal(yearComparison.primary.points[1].average, 60);
  assert.equal(yearComparison.primary.points[7].average, 80);
  assert.equal(yearComparison.comparison.points[1].average, 40);
});

test("builds comparison bounds and defaults", () => {
  assert.deepEqual(getComparisonPeriodBounds("month", "2024-02"), {
    startDate: "2024-02-01",
    endDate: "2024-02-29",
  });
  assert.deepEqual(getComparisonPeriodBounds("year", "2026"), {
    startDate: "2026-01-01",
    endDate: "2026-12-31",
  });
  assert.deepEqual(
    getDefaultComparisonPeriods([{ capturedAt: "2026-01-15 00:00:00", value: 1 }], "month"),
    { primaryPeriod: "2026-01", comparisonPeriod: "2025-12" }
  );
});

test("builds a daily compliance heatmap and ranks worst devices first", () => {
  const datedRecords = [
    { ...records[0], capturedAt: "2026-10-01 12:00:00" },
    { ...records[0], capturedAt: "2026-10-02 12:00:00", metricStatuses: { Voltage: "fail" } },
    { ...records[1], capturedAt: "2026-10-01 12:00:00" },
    { ...records[1], capturedAt: "2026-10-02 12:00:00" },
  ];
  const heatmap = buildComplianceHeatmap(datedRecords);
  const ranking = buildDeviceRankings(datedRecords);

  assert.deepEqual(heatmap.dates, ["2026-10-01", "2026-10-02"]);
  assert.deepEqual(heatmap.rows[0].statuses, ["pass", "fail"]);
  assert.equal(ranking[0].deviceId, "1");
  assert.equal(ranking[0].complianceRate, 50);
  assert.equal(ranking[0].performanceScore, 50);
  assert.equal(ranking[1].performanceScore, 50);
  assert.equal(ranking[1].complianceRate, 100);
});

test("builds a power quality event timeline including zero-event dates", () => {
  const timeline = buildPowerQualityTimeline(
    [
      { capturedAt: "2026-10-01 01:00:00", eventType: "Voltage Sag" },
      { capturedAt: "2026-10-01 02:00:00", eventType: "Voltage Sag" },
      { capturedAt: "2026-10-03 03:00:00", eventType: "Interruption" },
    ],
    { dates: ["2026-10-01", "2026-10-02", "2026-10-03"] }
  );

  assert.equal(timeline.total, 3);
  assert.equal(timeline.maxDailyTotal, 2);
  assert.equal(timeline.days[1].total, 0);
  assert.deepEqual(timeline.types.map((entry) => entry.type), ["Voltage Sag", "Interruption"]);
});

test("builds an hourly load profile for latest and previous calendar day", () => {
  const profile = buildHourlyLoadProfile([
    { capturedAt: "2026-10-02 08:00:00", value: 40 },
    { capturedAt: "2026-10-03 08:00:00", value: 60 },
    { capturedAt: "2026-10-03 09:00:00", value: 70 },
  ]);

  assert.equal(profile.latestDate, "2026-10-03");
  assert.equal(profile.previousDate, "2026-10-02");
  assert.equal(profile.hours[8].average, 50);
  assert.equal(profile.hours[8].latest, 60);
  assert.equal(profile.hours[8].previous, 40);
  assert.equal(profile.hours[9].latest, 70);
});
