"use strict";

const OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function validateSchedule(schedule) {
  if (!["daily", "weekly", "monthly"].includes(schedule?.frequency) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(schedule?.time || ""))) throw new Error("Invalid schedule frequency or time.");
  const day = Number(schedule.day);
  if (!Number.isInteger(day) || (schedule.frequency === "weekly" && (day < 1 || day > 7)) || (schedule.frequency === "monthly" && (day < 1 || day > 28))) throw new Error("Invalid schedule day.");
}

function malaysiaDateTime(date) {
  const time = new Date(date).getTime();
  if (!Number.isFinite(time)) throw new Error("Invalid date.");
  return new Date(time + OFFSET_MS);
}

function formatDate(date) { return date.toISOString().slice(0, 10); }
function shiftDays(date, days) { return new Date(date.getTime() + days * DAY_MS); }

function nextReportOccurrence(schedule, after = new Date()) {
  validateSchedule(schedule);
  const now = new Date(after);
  const local = malaysiaDateTime(now);
  const midnight = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()));
  const [hour, minute] = schedule.time.split(":").map(Number);
  for (let offset = 0; offset <= 370; offset += 1) {
    const day = shiftDays(midnight, offset);
    const weekday = day.getUTCDay() || 7;
    if (schedule.frequency === "weekly" && weekday !== Number(schedule.day)) continue;
    if (schedule.frequency === "monthly" && day.getUTCDate() !== Number(schedule.day)) continue;
    const run = new Date(day.getTime() + (hour * 60 + minute) * 60000 - OFFSET_MS);
    if (run.getTime() <= now.getTime()) continue;
    let start, end;
    if (schedule.frequency === "daily") start = end = shiftDays(day, -1);
    else if (schedule.frequency === "weekly") { start = shiftDays(day, -7); end = shiftDays(day, -1); }
    else {
      start = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() - 1, 1));
      end = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), 0));
    }
    return { runAt: run.toISOString(), runDate: formatDate(day), timeZone: "Asia/Kuala_Lumpur", periodStart: formatDate(start), periodEnd: formatDate(end) };
  }
  throw new Error("Could not calculate the next occurrence.");
}

class ReportScheduler {
  constructor({ store, queue, runJob, clock = () => new Date(), intervalMs = 60000 }) {
    if (!store || !queue || typeof runJob !== "function") throw new TypeError("A store, queue and report job handler are required.");
    this.store = store; this.queue = queue; this.runJob = runJob; this.clock = clock; this.intervalMs = intervalMs;
    this.timer = null; this.scanning = false;
  }
  start() {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.tick().catch((error) => console.error("Report scheduler scan failed:", error)); }, this.intervalMs);
    this.timer.unref?.();
    void this.tick().catch((error) => console.error("Report scheduler scan failed:", error));
  }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }
  async tick() {
    if (this.scanning) return;
    this.scanning = true;
    try {
      const now = new Date(this.clock());
      const schedules = await this.store.listEnabledReportSchedules();
      for (const entry of schedules) {
        const occurrence = nextReportOccurrence(entry.schedule, new Date(now.getTime() - 86400000));
        if (new Date(occurrence.runAt).getTime() > now.getTime()) continue;
        const key = JSON.stringify([entry.projectName, entry.schedule.id, occurrence.runAt]);
        const claimed = await this.store.claimReportRun({ key, projectName: entry.projectName, scheduleId: entry.schedule.id, ...occurrence });
        if (!claimed) continue;
        try {
          const result = this.queue.enqueue(key, async () => {
            await this.store.updateReportRun(key, "running");
            try { await this.runJob(entry, occurrence); await this.store.updateReportRun(key, "completed"); }
            catch (error) { await this.store.updateReportRun(key, "failed", String(error?.message || error)); }
          });
          void result.catch((error) => console.error("Report queue failed:", error));
        } catch (error) { await this.store.updateReportRun(key, "failed", String(error?.message || error)); }
      }
    } finally { this.scanning = false; }
  }
}

module.exports = { nextReportOccurrence, ReportScheduler };
