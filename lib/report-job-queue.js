"use strict";

class ReportJobQueue {
  constructor({ maxPending = 100, concurrency = 1 } = {}) {
    if (!Number.isInteger(maxPending) || maxPending < 1 || !Number.isInteger(concurrency) || concurrency < 1) throw new TypeError("Queue limits must be positive integers.");
    this.maxPending = maxPending;
    this.concurrency = concurrency;
    this.pending = [];
    this.active = 0;
    this.keys = new Set();
    this.closed = false;
    this.idleWaiters = [];
  }

  enqueue(key, run) {
    const id = String(key || "").trim();
    if (!id || typeof run !== "function") throw new TypeError("A job key and function are required.");
    if (this.closed) throw new Error("Report queue is closed.");
    if (this.keys.has(id)) throw new Error("A report job with this key is already queued or running.");
    if (this.pending.length >= this.maxPending) throw new Error("Report queue is full.");
    this.keys.add(id);
    const result = new Promise((resolve, reject) => this.pending.push({ id, run, resolve, reject }));
    this.drain();
    return result;
  }

  drain() {
    while (this.active < this.concurrency && this.pending.length) {
      const job = this.pending.shift();
      this.active += 1;
      Promise.resolve().then(job.run).then(job.resolve, job.reject).finally(() => {
        this.active -= 1;
        this.keys.delete(job.id);
        this.drain();
        if (!this.active && !this.pending.length) this.idleWaiters.splice(0).forEach((resolve) => resolve());
      });
    }
  }

  close() {
    this.closed = true;
    if (!this.active && !this.pending.length) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }
}

module.exports = { ReportJobQueue };
