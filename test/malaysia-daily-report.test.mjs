import test from "node:test";
import assert from "node:assert/strict";
import {
  aggregateMalaysiaHourlyReadings,
  isMalaysiaMidnight,
  malaysiaDailyWindow,
} from "../js/domain/malaysia-daily-report.mjs";

const token = (iso) => `UTCSEC_${Date.parse(iso) / 1000}`;

test("custom days use Malaysian midnight through 23:59:59", () => {
  assert.deepEqual(malaysiaDailyWindow("custom", "2026-11-01", "2026-11-02"), {
    start: token("2026-10-31T16:00:00Z"),
    end: token("2026-11-02T15:59:59Z"),
  });
});

test("today and previous month follow Malaysian date across UTC boundaries", () => {
  const now = new Date("2026-11-30T17:00:00Z");
  assert.deepEqual(malaysiaDailyWindow("today", "", "", now), {
    start: token("2026-11-30T16:00:00Z"),
    end: token("2026-12-01T15:59:59Z"),
  });
  assert.deepEqual(malaysiaDailyWindow("lastmonth", "", "", now), {
    start: token("2026-10-31T16:00:00Z"),
    end: token("2026-11-30T15:59:59Z"),
  });
});

test("six months clamps short months and last year covers its full calendar year", () => {
  const now = new Date("2024-08-30T17:00:00Z"); // August 31 in Malaysia
  assert.deepEqual(malaysiaDailyWindow("last6", "", "", now), {
    start: token("2024-02-28T16:00:00Z"),
    end: token("2024-08-31T15:59:59Z"),
  });
  assert.deepEqual(malaysiaDailyWindow("lastyear", "", "", now), {
    start: token("2022-12-31T16:00:00Z"),
    end: token("2023-12-31T15:59:59Z"),
  });
});

test("detects whether a daily bucket is aligned to Malaysian midnight", () => {
  assert.equal(isMalaysiaMidnight("2026-10-31T16:00:00Z"), true);
  assert.equal(isMalaysiaMidnight("2026-11-01T00:00:00Z"), false);
});

test("hourly averages are grouped by Malaysian date with extrema retained", () => {
  const readings = [
    { deviceId: "1", capturedAt: "2026-10-31T16:00:00Z", metrics: { V1: "10", V1_Min: "8", V1_Max: "12", VUnit: "V" } },
    { deviceId: "1", capturedAt: "2026-11-01T15:00:00Z", metrics: { V1: "14", V1_Min: "13", V1_Max: "16", VUnit: "V" } },
    { deviceId: "1", capturedAt: "2026-11-01T16:00:00Z", metrics: { V1: "20", V1_Min: "19", V1_Max: "21", VUnit: "V" } },
  ];
  assert.deepEqual(aggregateMalaysiaHourlyReadings(readings), [
    { deviceId: "1", capturedAt: "2026-10-31T16:00:00.000Z", metrics: { V1_Min: "8.00", V1_Max: "16.00", VUnit: "V", V1: "12.00" } },
    { deviceId: "1", capturedAt: "2026-11-01T16:00:00.000Z", metrics: { V1_Min: "19.00", V1_Max: "21.00", VUnit: "V", V1: "20.00" } },
  ]);
});

test("daily aggregation retains the voltage channel basis", () => {
  const rows = aggregateMalaysiaHourlyReadings([
    { deviceId: "1", capturedAt: "2026-10-31T16:00:00Z", metrics: { V1: "400", V_BASIS: "line-line" } },
  ]);
  assert.equal(rows[0].metrics.V_BASIS, "line-line");
});
