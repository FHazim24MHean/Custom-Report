const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { createReportServer } = require("../lib/server-app");

function passwordHash(password) {
  const salt = Buffer.alloc(16, 1);
  return `scrypt:${salt.toString("hex")}:${crypto.scryptSync(password, salt, 64).toString("hex")}`;
}

test("keeps reports public while protecting configuration changes", async (t) => {
  const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), "custom-report-access-"));
  t.after(() => fs.promises.rm(directory, { recursive: true, force: true }));

  const server = createReportServer({
    apiOrigin: "http://127.0.0.1:9",
    staticRoot: path.resolve(__dirname, ".."),
    metadataPath: path.join(directory, "metadata.json"),
    configUsername: "configadmin",
    configPasswordHash: passwordHash("configuration-password-123"),
  });
  const project = await server.metadataStore.createSubstation("Project A", "SS12");
  await server.metadataStore.createReportLink({
    slug: "ss12-ht",
    projectName: "Project A",
    groupType: "substation",
    groupId: project.substations[0].id,
    side: "HT",
    range: "today",
    reportType: "histvalues",
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections?.();
  }));

  const origin = `http://127.0.0.1:${server.address().port}`;
  const mainPage = await fetch(`${origin}/`, { redirect: "manual" });
  assert.equal(mainPage.status, 200);
  assert.equal(mainPage.headers.get("location"), null);

  const shortLink = await fetch(`${origin}/r/ss12-ht?autorun=1`, {
    headers: { Accept: "text/html" },
    redirect: "manual",
  });
  assert.equal(shortLink.status, 200);
  assert.equal(shortLink.headers.get("location"), null);

  const apiResponse = await fetch(`${origin}/app-api/projects/Project%20A/substations`);
  assert.equal(apiResponse.status, 200);
  assert.equal((await apiResponse.json()).substations[0].name, "SS12");
  assert.equal((await fetch(`${origin}/app-api/projects/Project%20A/scheduled-reports`)).status, 401);
  assert.equal((await fetch(`${origin}/app-api/projects/Project%20A/report-recipients`)).status, 401);

  const statusBeforeLogin = await fetch(`${origin}/auth/status`).then((response) => response.json());
  assert.deepEqual(statusBeforeLogin, { configured: true, authenticated: false, username: "" });

  const blockedMutation = await fetch(`${origin}/app-api/projects/Project%20A/substations`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "SS13" }),
  });
  assert.equal(blockedMutation.status, 401);
  assert.deepEqual(await blockedMutation.json(), { error: "Configuration login required." });
  const blockedSensorMapping = await fetch(`${origin}/app-api/projects/Project%20A/transformer-sensors`, {
    method: "PUT", headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ mappings: [{ deviceId: "101", temperatureDeviceId: "201" }] }),
  });
  assert.equal(blockedSensorMapping.status, 401);
  const blockedPreview = await fetch(`${origin}/app-api/projects/Project%20A/scheduled-report-preview`, {
    method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify({ scopeType: "devices", scopeIds: ["101"] }),
  });
  assert.equal(blockedPreview.status, 401);

  const badLogin = await fetch(`${origin}/auth/login`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ username: "configadmin", password: "incorrect-password" }),
  });
  assert.equal(badLogin.status, 401);

  const login = await fetch(`${origin}/auth/login`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({
      username: "configadmin",
      password: "configuration-password-123",
    }),
  });
  assert.equal(login.status, 200);
  const sessionCookie = login.headers.get("set-cookie").split(";", 1)[0];

  const statusAfterLogin = await fetch(`${origin}/auth/status`, {
    headers: { Cookie: sessionCookie },
  }).then((response) => response.json());
  assert.deepEqual(statusAfterLogin, {
    configured: true,
    authenticated: true,
    username: "configadmin",
  });

  const allowedMutation = await fetch(`${origin}/app-api/projects/Project%20A/substations`, {
    method: "POST",
    headers: {
      Origin: origin,
      Cookie: sessionCookie,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ name: "SS13" }),
  });
  assert.equal(allowedMutation.status, 201);
  const savedSensors = await fetch(`${origin}/app-api/projects/Project%20A/transformer-sensors`, {
    method: "PUT", headers: { Origin: origin, Cookie: sessionCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ mappings: [{ deviceId: "101", temperatureDeviceId: "201", pressureDeviceId: "202" }] }),
  });
  assert.equal(savedSensors.status, 200);
  assert.equal((await savedSensors.json()).transformerSensorMappings[0].pressureDeviceId, "202");
  const preview = await fetch(`${origin}/app-api/projects/Project%20A/scheduled-report-preview`, {
    method: "POST", headers: { Origin: origin, Cookie: sessionCookie, "Content-Type": "application/json" }, body: JSON.stringify({ scopeType: "devices", scopeIds: ["101"] }),
  });
  assert.deepEqual((await preview.json()).selectedDeviceIds, ["101"]);

  const schedule = { id: "draft-1", name: "Daily", frequency: "daily", time: "08:00", day: 1, scopeType: "devices", scopeIds: ["101"], recipients: ["operator@example.com"], formats: ["pdf", "xlsx"], subject: "Report {project}", body: "Report for {period}", enabled: true };
  const saved = await fetch(`${origin}/app-api/projects/Project%20A/scheduled-reports`, {
    method: "PUT", headers: { Origin: origin, Cookie: sessionCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ schedules: [schedule] }),
  });
  assert.equal(saved.status, 200);
  assert.equal((await saved.json())[0].enabled, false);
  server.config.fetchImpl = async (url) => String(url).includes("/hist/values")
    ? Response.json({ value: [] }) : new Response(null, { status: 204 });
  const collection = await fetch(`${origin}/app-api/projects/Project%20A/scheduled-report-collection-test`, {
    method: "POST", headers: { Origin: origin, Cookie: sessionCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ scheduleId: "draft-1", startDate: "2026-12-01", endDate: "2026-12-01" }),
  });
  assert.equal(collection.status, 200);
  const collectionResult = await collection.json();
  assert.equal(collectionResult.complete, false);
  assert.equal(collectionResult.unavailable[0].deviceId, "101");
  const loaded = await fetch(`${origin}/app-api/projects/Project%20A/scheduled-reports`, { headers: { Cookie: sessionCookie } });
  assert.equal((await loaded.json())[0].recipients[0], "operator@example.com");
  assert.equal((await fetch(`${origin}/app-api/projects/Project%20A/scheduled-reports`)).status, 401);
  const recipients = await fetch(`${origin}/app-api/projects/Project%20A/report-recipients`, {
    method: "PUT", headers: { Origin: origin, Cookie: sessionCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ recipients: ["Operator@Example.com", "operator@example.com"] }),
  });
  assert.deepEqual(await recipients.json(), ["operator@example.com"]);
  assert.equal((await fetch(`${origin}/app-api/projects/Project%20A/report-recipients`)).status, 401);
  assert.equal(JSON.stringify(await (await fetch(`${origin}/app-api/projects/Project%20A/substations`)).json()).includes("operator@example.com"), false);
  const invalid = await fetch(`${origin}/app-api/projects/Project%20A/scheduled-reports`, {
    method: "PUT", headers: { Origin: origin, Cookie: sessionCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ schedules: [{ ...schedule, subject: "Report\r\nBcc: evil@example.com" }] }),
  });
  assert.equal(invalid.status, 400);

  assert.equal((await fetch(`${origin}/login.html`)).status, 404);
});
