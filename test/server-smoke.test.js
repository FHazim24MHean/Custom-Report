const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { createReportServer } = require("../lib/server-app");

function passwordHash(password) {
  const salt = Buffer.alloc(16, 2);
  return `scrypt:${salt.toString("hex")}:${crypto.scryptSync(password, salt, 64).toString("hex")}`;
}

test("serves health, browser modules, and project configuration", async (t) => {
  const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), "custom-report-server-"));
  t.after(() => fs.promises.rm(directory, { recursive: true, force: true }));
  const server = createReportServer({
    apiOrigin: "http://127.0.0.1:9",
    staticRoot: path.resolve(__dirname, ".."),
    metadataPath: path.join(directory, "metadata.json"),
    configUsername: "configadmin",
    configPasswordHash: passwordHash("configuration-password-123"),
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections?.();
  }));
  const origin = `http://127.0.0.1:${server.address().port}`;

  const rendered = await fetch(`${origin}/report-render`, {
    method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ format: "pdf", report: { project: "A", devices: [{ id: "1", sections: [{ role: "table", columns: ["Device"], rows: [{ Device: "Meter" }] }] }] } }),
  });
  assert.equal(rendered.status, 200);
  assert.match(rendered.headers.get("content-type"), /application\/pdf/);
  assert.equal(Buffer.from(await rendered.arrayBuffer()).subarray(0, 5).toString(), "%PDF-");
  const blocked = await fetch(`${origin}/report-render`, {
    method: "POST", headers: { Origin: "http://other.example", "Content-Type": "application/json" },
    body: JSON.stringify({ format: "pdf" }),
  });
  assert.equal(blocked.status, 403);

  const health = await fetch(`${origin}/health`).then((response) => response.json());
  assert.deepEqual(health, { status: "ok", persistence: "json" });

  const moduleResponse = await fetch(`${origin}/js/domain/report-math.mjs`);
  assert.equal(moduleResponse.status, 200);
  assert.match(moduleResponse.headers.get("content-type"), /javascript/);
  assert.equal((await fetch(`${origin}/js/domain/report-analytics.mjs`)).status, 200);
  assert.equal((await fetch(`${origin}/js/domain/billing-analytics.mjs`)).status, 200);
  assert.equal((await fetch(`${origin}/js/domain/table-columns.mjs`)).status, 200);
  assert.equal((await fetch(`${origin}/js/domain/value-description-aliases.mjs`)).status, 200);
  assert.equal((await fetch(`${origin}/js/domain/report-device-filter.mjs`)).status, 200);
  assert.equal((await fetch(`${origin}/js/domain/gridvis-event-types.mjs`)).status, 200);

  assert.equal((await fetch(`${origin}/app.mjs`)).status, 200);
  assert.equal((await fetch(`${origin}/vendor/exceljs.min.js`)).status, 200);

  const project = await fetch(`${origin}/app-api/projects/Project%20A/substations`).then((response) => response.json());
  assert.deepEqual(project.thresholdOverridesByDevice, {});
  assert.deepEqual(project.transformerMappings, []);
  assert.equal(project.billingConfiguration.tariffName, "Custom tariff");

  const loginResponse = await fetch(`${origin}/auth/login`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({
      username: "configadmin",
      password: "configuration-password-123",
    }),
  });
  assert.equal(loginResponse.status, 200);
  const sessionCookie = loginResponse.headers.get("set-cookie").split(";", 1)[0];

  const thresholdResponse = await fetch(`${origin}/app-api/projects/Project%20A/device-thresholds`, {
    method: "PUT",
    headers: { Origin: origin, Cookie: sessionCookie, "Content-Type": "application/json" },
    body: JSON.stringify({
      thresholdsByDevice: { 101: { POWER_FACTOR: { min: 0.9, max: 1 } } },
    }),
  });
  assert.equal(thresholdResponse.status, 200);
  const savedProject = await thresholdResponse.json();
  assert.equal(savedProject.thresholdOverridesByDevice[101].POWER_FACTOR.min, 0.9);

  const billingConfigResponse = await fetch(`${origin}/app-api/projects/Project%20A/billing-configuration`, {
    method: "PUT",
    headers: { Origin: origin, Cookie: sessionCookie, "Content-Type": "application/json" },
    body: JSON.stringify({
      configuration: { tariffName: "C1", flatEnergyRate: 0.5, afaRateSen: -0.47 },
    }),
  });
  assert.equal(billingConfigResponse.status, 200);
  const billingProject = await billingConfigResponse.json();
  assert.equal(billingProject.billingConfiguration.flatEnergyRate, 0.5);
  assert.equal(billingProject.billingConfiguration.afaRateSen, -0.47);
});
