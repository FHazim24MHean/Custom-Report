const test = require("node:test");
const assert = require("node:assert/strict");
const os = require("os");
const path = require("path");
const fs = require("fs");
const { nextReportOccurrence, ReportScheduler } = require("../lib/report-schedule");
const { ReportJobQueue } = require("../lib/report-job-queue");
const { MetadataStore } = require("../lib/metadata-store");

test("calculates Malaysian daily, weekly and monthly periods across calendar boundaries", () => {
  const daily = nextReportOccurrence({ frequency: "daily", time: "08:00", day: 1 }, "2026-12-31T23:59:00Z");
  assert.deepEqual(daily, { runAt: "2027-01-01T00:00:00.000Z", runDate: "2027-01-01", timeZone: "Asia/Kuala_Lumpur", periodStart: "2026-12-31", periodEnd: "2026-12-31" });
  const weekly = nextReportOccurrence({ frequency: "weekly", time: "08:00", day: 1 }, "2026-12-06T23:00:00Z");
  assert.equal(weekly.runDate, "2026-12-07");
  assert.equal(weekly.periodStart, "2026-11-30");
  assert.equal(weekly.periodEnd, "2026-12-06");
  const monthly = nextReportOccurrence({ frequency: "monthly", time: "08:00", day: 1 }, "2024-02-28T00:00:00Z");
  assert.equal(monthly.runDate, "2024-03-01");
  assert.equal(monthly.periodStart, "2024-02-01");
  assert.equal(monthly.periodEnd, "2024-02-29");
  assert.throws(() => nextReportOccurrence({ frequency: "monthly", time: "25:00", day: 1 }));
});

test("claims a due run once across repeated scheduler scans", async (t) => {
  const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), "report-scheduler-"));
  t.after(() => fs.promises.rm(directory, { recursive: true, force: true }));
  const store = new MetadataStore(path.join(directory, "metadata.json"));
  await store.mutate((data) => data.scheduledReports.push({ project_name: "Project A", schedule: { id: "test", enabled: true, frequency: "daily", time: "08:00", day: 1 } }));
  const queue = new ReportJobQueue();
  let calls = 0;
  const scheduler = new ReportScheduler({ store, queue, clock: () => new Date("2026-12-07T00:05:00Z"), runJob: async () => { calls += 1; } });
  await scheduler.tick();
  await scheduler.tick();
  await queue.close();
  assert.equal(calls, 1);
  const runs = await store.getReportRuns("Project A");
  assert.equal(runs.length, 1);
  assert.equal(runs[0].status, "completed");
  assert.equal(runs[0].periodStart, "2026-12-06");
});

test("does not run disabled schedules and records handler failures", async (t) => {
  const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), "report-scheduler-"));
  t.after(() => fs.promises.rm(directory, { recursive: true, force: true }));
  const store = new MetadataStore(path.join(directory, "metadata.json"));
  await store.mutate((data) => data.scheduledReports.push(
    { project_name: "Project A", schedule: { id: "off", enabled: false, frequency: "daily", time: "08:00", day: 1 } },
    { project_name: "Project A", schedule: { id: "fail", enabled: true, frequency: "daily", time: "08:00", day: 1 } },
  ));
  const queue = new ReportJobQueue();
  const scheduler = new ReportScheduler({ store, queue, clock: () => new Date("2026-12-07T00:05:00Z"), runJob: async () => { throw new Error("report failed"); } });
  await scheduler.tick();
  await queue.close();
  const runs = await store.getReportRuns("Project A");
  assert.equal(runs.length, 1);
  assert.equal(runs[0].scheduleId, "fail");
  assert.equal(runs[0].status, "failed");
});
