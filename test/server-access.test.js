const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { createReportServer } = require("../lib/server-app");

test("serves report pages, links, and APIs without a report login", async (t) => {
  const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), "custom-report-access-"));
  t.after(() => fs.promises.rm(directory, { recursive: true, force: true }));

  const server = createReportServer({
    apiOrigin: "http://127.0.0.1:9",
    staticRoot: path.resolve(__dirname, ".."),
    metadataPath: path.join(directory, "metadata.json"),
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

  assert.equal((await fetch(`${origin}/login.html`)).status, 404);
  assert.equal((await fetch(`${origin}/auth/login`)).status, 404);
});
