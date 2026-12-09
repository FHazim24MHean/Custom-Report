import test from "node:test";
import assert from "node:assert/strict";
import { batchPowerFactorDays, choosePowerFactorReadings, fetchPowerFactorBatch, fetchPowerFactorByPriority, planPowerFactorSources, withPowerFactorNativeFallback } from "../js/domain/power-factor-source.mjs";
import { aggregateMalaysiaHourlyReadings } from "../js/domain/malaysia-daily-report.mjs";

const reading = (phase, value, time = "2026-12-01T00:00:00Z", deviceId = "1") => ({ deviceId, capturedAt: time, powerFactorPhase: phase, metrics: { POWER_FACTOR: value, POWER_FACTOR_Min: value } });
test("prefers the advertised 900-second CosPhi recording regardless of catalogue order", () => {
  const sources = planPowerFactorSources([{ value: "CosPhi", type: "L1", timebase: 600 }, { value: "CosPhi", type: "L1", timebase: 900 }, { value: "CosPhi", type: "L1", timebase: 900 }, { value: "CosPhi", type: "L2", timebase: 600 }]);
  assert.deepEqual(sources[0].nativeTimebases, [900, 600]);
  assert.deepEqual(sources[1].nativeTimebases, [600]);
});
test("prefers L1 and falls back independently for each device and interval", () => {
  const input = [reading("SUM13", 0.95), reading("L2", 0.9), reading("L1", 0.8), reading("L1", 0, "2026-12-02T00:00:00Z"), reading("L2", 0.7, "2026-12-02T00:00:00Z"), reading("L1", "N/A", "2026-12-01T00:00:00Z", "2"), reading("L3", 0.6, "2026-12-01T00:00:00Z", "2"), reading("L1", 0, "2026-12-03T00:00:00Z")];
  const result = choosePowerFactorReadings(input);
  assert.deepEqual(result.map((item) => [item.deviceId, item.powerFactorPhase, item.metrics.POWER_FACTOR]), [["1", "L1", 0.8], ["1", "L2", 0.7], ["2", "L3", 0.6]]);
  assert.equal(result[1].metrics.POWER_FACTOR_Min, 0.7);
});
test("daily aggregation retains the source channel", () => {
  assert.equal(aggregateMalaysiaHourlyReadings([reading("L2", 0.9)])[0].powerFactorPhase, "L2");
});

test("uses valid native interval readings when an aggregated request fails or is empty", async () => {
  const intervals = [reading("L1", 0.6285606622695923, "2026-10-31T16:00:00Z"), reading("L1", 0.6361175775527954, "2026-10-31T16:15:00Z")];
  let calls = 0;
  const native = async () => { calls++; return aggregateMalaysiaHourlyReadings(intervals); };
  const result = await withPowerFactorNativeFallback(async () => { throw new Error("HTTP 500"); }, native);
  assert.equal(result[0].metrics.POWER_FACTOR, "0.632339");
  assert.equal(result[0].capturedAt, "2026-10-31T16:00:00.000Z");
  await withPowerFactorNativeFallback(async () => [], native);
  await withPowerFactorNativeFallback(async () => [reading("L1", 0)], native);
  assert.equal(calls, 3);
  await withPowerFactorNativeFallback(async () => [reading("L1", 0.8)], native);
  assert.equal(calls, 3);
  await assert.rejects(withPowerFactorNativeFallback(async () => { throw Object.assign(new Error("cancelled"), { name: "AbortError" }); }, native), { name: "AbortError" });
  assert.equal(calls, 3);
});

test("fills missing days from native readings without replacing valid daily results", async () => {
  const first = reading("L1", 0.8, "2026-10-31T16:00:00.000Z");
  const second = reading("L1", 0.7, "2026-11-01T16:00:00.000Z");
  const result = await withPowerFactorNativeFallback(async () => [first], async (missing) => {
    assert.deepEqual(missing, [Date.parse(second.capturedAt)]);
    return [reading("L1", 0.9, first.capturedAt), second];
  }, [Date.parse(first.capturedAt), Date.parse(second.capturedAt)]);
  assert.deepEqual(result.map((item) => item.metrics.POWER_FACTOR), [0.8, 0.7]);
});

test("batches consecutive missing days without fetching intervening days", () => {
  const day = 86400000;
  const dates = Array.from({ length: 30 }, (_, index) => index * day);
  assert.deepEqual(batchPowerFactorDays(dates).map((batch) => batch.length), [7, 7, 7, 7, 2]);
  assert.deepEqual(batchPowerFactorDays([0, day, 3 * day]), [[0, day], [3 * day]]);
});

test("splits rejected batches while preserving successful days", async () => {
  const calls = [];
  const result = await fetchPowerFactorBatch([1, 2, 3, 4], async (days) => {
    calls.push(days);
    if (days.length > 1 || days[0] === 3) throw new Error("API request failed (500)");
    return days;
  });
  assert.deepEqual(result.readings, [1, 2, 4]);
  assert.equal(result.errors.length, 1);
  const denied = await fetchPowerFactorBatch([1, 2], async () => { throw new Error("API request failed (401)"); });
  assert.equal(denied.errors.length, 1);
  await assert.rejects(fetchPowerFactorBatch([1, 2], async () => { throw Object.assign(new Error("cancelled"), { name: "AbortError" }); }), { name: "AbortError" });
});

test("queries L1 first and only requests other channels for missing days", async () => {
  const day1 = Date.parse("2026-12-01T00:00:00Z"), day2 = Date.parse("2026-12-02T00:00:00Z");
  const calls = [];
  const specs = [{ phase: "SUM13" }, { phase: "L2" }, { phase: "L1" }, { phase: "L3" }];
  const result = await fetchPowerFactorByPriority(specs, [day1, day2], async (spec, missing) => {
    calls.push([spec.phase, [...missing]]);
    return spec.phase === "L1" ? [reading("L1", 0.9)] : [reading("L2", 0.8, "2026-12-02T00:00:00Z")];
  });
  assert.deepEqual(calls, [["L1", [day1, day2]], ["L2", [day2]]]);
  assert.deepEqual(result.map((item) => item.metrics.POWER_FACTOR), [0.9, 0.8]);
  calls.length = 0;
  await fetchPowerFactorByPriority(specs, [day1], async (spec) => { calls.push(spec.phase); return [reading("L1", 0.95)]; });
  assert.deepEqual(calls, ["L1"]);
  calls.length = 0;
  const recovered = await fetchPowerFactorByPriority(specs, [day1], async (spec) => {
    calls.push(spec.phase);
    if (spec.phase === "L1") throw new Error("GridVis error");
    return [reading("L2", 0.88)];
  });
  assert.deepEqual(calls, ["L1", "L2"]);
  assert.equal(recovered[0].metrics.POWER_FACTOR, 0.88);
  await assert.rejects(fetchPowerFactorByPriority(specs, [day1], async () => { throw Object.assign(new Error("cancelled"), { name: "AbortError" }); }), { name: "AbortError" });
});
