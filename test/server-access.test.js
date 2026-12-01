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

  const statusBeforeLogin = await fetch(`${origin}/auth/status`).then((response) => response.json());
  assert.deepEqual(statusBeforeLogin, { configured: true, authenticated: false, username: "" });

  const blockedMutation = await fetch(`${origin}/app-api/projects/Project%20A/substations`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "SS13" }),
  });
  assert.equal(blockedMutation.status, 401);
  assert.deepEqual(await blockedMutation.json(), { error: "Configuration login required." });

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

  assert.equal((await fetch(`${origin}/login.html`)).status, 404);
});
