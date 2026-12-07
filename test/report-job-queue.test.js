const test = require("node:test");
const assert = require("node:assert/strict");
const { ReportJobQueue } = require("../lib/report-job-queue");

test("serializes jobs, rejects duplicates and bounds pending work", async () => {
  const queue = new ReportJobQueue({ concurrency: 1, maxPending: 1 });
  const order = [];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const first = queue.enqueue("first", async () => { order.push("first"); await gate; return 1; });
  const second = queue.enqueue("second", async () => { order.push("second"); return 2; });
  assert.throws(() => queue.enqueue("first", () => {}), /already/);
  assert.throws(() => queue.enqueue("third", () => {}), /full/);
  const closed = queue.close();
  assert.throws(() => queue.enqueue("third", () => {}), /closed/);
  release();
  assert.deepEqual(await Promise.all([first, second]), [1, 2]);
  await closed;
  assert.deepEqual(order, ["first", "second"]);
});

test("continues after failed jobs", async () => {
  const queue = new ReportJobQueue();
  const failed = queue.enqueue("failed", () => { throw new Error("failure"); });
  const next = queue.enqueue("next", () => "ok");
  await assert.rejects(failed, /failure/);
  assert.equal(await next, "ok");
  await queue.close();
});
