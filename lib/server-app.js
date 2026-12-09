const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { Readable } = require("stream");

const { MetadataStore } = require("./metadata-store");
const { ReportJobQueue } = require("./report-job-queue");
const { resolveScheduledReportScope } = require("./scheduled-report-scope");
const { nextReportOccurrence } = require("./report-schedule");
const { renderPdf, renderExcel } = require("./server-report-renderer");

const APP_API_PREFIX = "/app-api";
const CONFIG_SESSION_COOKIE = "config_session";
const SESSION_IDLE_MS = 24 * 60 * 60 * 1000;
const CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
};
const ROOT_STATIC_FILES = new Set([
  "/index.html",
  "/app.mjs",
  "/styles.css",
]);

function createReportServer(options) {
  const config = normalizeOptions(options);
  const store = options?.store || new MetadataStore(config.metadataPath);
  const sessions = new Map();
  const reportJobQueue = new ReportJobQueue({ concurrency: 1, maxPending: 100 });
  const renderQueue = new ReportJobQueue({ concurrency: 1, maxPending: 2 });
  const loginAttempts = new Map();

  const server = http.createServer(async (req, res) => {
    if (!req.url) return send(res, 400, "Bad request");

    try {
      const requestUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);
      const shortLinkSlug = parseShortReportSlug(requestUrl.pathname);

      if (requestUrl.pathname === "/auth/status" && isReadMethod(req.method)) {
        const session = currentSession(req, sessions);
        return sendJson(res, 200, {
          configured: config.configAuthConfigured,
          authenticated: Boolean(session),
          username: session?.username || "",
        });
      }
      if (requestUrl.pathname === "/auth/login") {
        return handleLogin(req, res, config, sessions, loginAttempts);
      }
      if (requestUrl.pathname === "/auth/logout") {
        if (req.method !== "POST" || !hasMatchingOrigin(req, config)) return send(res, 403, "Forbidden");
        sessions.delete(getCookie(req, CONFIG_SESSION_COOKIE));
        res.setHeader("Set-Cookie", sessionCookie(req, config));
        return sendJson(res, 200, { status: "signed-out" });
      }
      if (requestUrl.pathname === "/health" && isReadMethod(req.method)) {
        return sendJson(res, 200, { status: "ok", persistence: "json" });
      }
      if (requestUrl.pathname === "/health/deep" && isReadMethod(req.method)) {
        return handleDeepHealth(res, config, store);
      }

      if (!isReadMethod(req.method) && !hasMatchingOrigin(req, config)) return send(res, 403, "Forbidden");
      if (requestUrl.pathname === "/report-render" && req.method === "POST") {
        const body = await readJsonBody(req);
        if (!["pdf", "xlsx"].includes(body?.format)) return send(res, 400, "Unsupported report format.");
        let pending;
        try { pending = renderQueue.enqueue(crypto.randomUUID(), () => body.format === "pdf" ? renderPdf(body.report) : renderExcel(body.report)); }
        catch (error) { return send(res, 503, error.message); }
        try {
          const result = await pending;
          res.writeHead(200, { "Content-Type": body.format === "pdf" ? "application/pdf" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Cache-Control": "no-store", "Content-Length": result.length });
          return res.end(result);
        } catch (error) { return send(res, 400, error.message); }
      }
      if (/^\/app-api\/projects\/[^/]+\/(scheduled-reports|report-recipients|report-runs)\/?$/.test(requestUrl.pathname) && !currentSession(req, sessions)) {
        return sendJson(res, 401, { error: "Configuration login required." });
      }
      if (
        requestUrl.pathname.startsWith(`${APP_API_PREFIX}/`) &&
        !isReadMethod(req.method) &&
        !currentSession(req, sessions)
      ) {
        return sendJson(res, 401, { error: "Configuration login required." });
      }
      if (requestUrl.pathname.startsWith(`${APP_API_PREFIX}/`)) return await handleAppApi(req, res, requestUrl, store, config, reportJobQueue);
      if (requestUrl.pathname.startsWith("/rest/")) return proxyApi(req, res, config);

      if (shortLinkSlug) {
        if (!isReadMethod(req.method)) return send(res, 405, "Method not allowed");
        await store.getReportLink(shortLinkSlug, { enabledOnly: true });
        return serveStatic(req, res, config.staticRoot, "/index.html");
      }
      if (!isReadMethod(req.method)) return send(res, 405, "Method not allowed");
      return serveStatic(req, res, config.staticRoot, requestUrl.pathname);
    } catch (error) {
      const statusCode = Number.isInteger(error?.statusCode) ? error.statusCode : 500;
      if (statusCode >= 500) console.error(error);
      return send(res, statusCode, error.message || "Unexpected server error.");
    }
  });

  server.metadataStore = store;
  server.reportJobQueue = reportJobQueue;
  server.on("close", () => { void reportJobQueue.close(); });
  server.on("close", () => { void renderQueue.close(); });
  server.config = config;
  return server;
}

function normalizeOptions(options = {}) {
  const staticRoot = path.resolve(options.staticRoot || process.cwd());
  const apiOrigin = new URL(options.apiOrigin || "http://gridvisdemo.site:8080").origin;
  const configUsername = String(options.configUsername || "").trim();
  const configPasswordHash = String(options.configPasswordHash || "").trim();
  const configAuthConfigured = Boolean(
    configUsername && /^scrypt:[a-f0-9]{32}:[a-f0-9]{128}$/i.test(configPasswordHash)
  );
  if ((configUsername || configPasswordHash) && !configAuthConfigured) {
    throw new Error("Set CONFIG_USERNAME and a valid CONFIG_PASSWORD_HASH together.");
  }
  return {
    staticRoot,
    apiOrigin,
    metadataPath: path.resolve(options.metadataPath),
    configUsername,
    configPasswordHash,
    configAuthConfigured,
    trustProxyHttps: options.trustProxyHttps === true,
    upstreamHeaders: options.upstreamHeaders || {},
    fetchImpl: options.fetchImpl || global.fetch,
  };
}

async function handleLogin(req, res, config, sessions, loginAttempts) {
  if (req.method !== "POST" || !hasMatchingOrigin(req, config)) return send(res, 403, "Forbidden");
  if (!config.configAuthConfigured) {
    return sendJson(res, 503, { error: "Configuration login is not configured." });
  }

  const ip = req.socket.remoteAddress || "unknown";
  const attempt = loginAttempts.get(ip);
  if (attempt?.until > Date.now()) {
    return sendJson(res, 429, { error: "Too many attempts. Try again later." });
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (_error) {
    return sendJson(res, 400, { error: "Invalid request." });
  }
  const username = String(body?.username || "").trim();
  const password = String(body?.password || "");
  const valid =
    username.length <= 256 &&
    password.length <= 1024 &&
    username === config.configUsername &&
    verifyPassword(password, config.configPasswordHash);
  if (!valid) {
    const failures = (attempt?.failures || 0) + 1;
    loginAttempts.set(ip, {
      failures,
      until: failures >= 5 ? Date.now() + 15 * 60 * 1000 : 0,
    });
    return sendJson(res, 401, { error: "Invalid username or password." });
  }

  loginAttempts.delete(ip);
  const token = crypto.randomBytes(32).toString("hex");
  sessions.set(token, { username, lastSeen: Date.now() });
  res.setHeader("Set-Cookie", sessionCookie(req, config, token));
  return sendJson(res, 200, { username });
}

function currentSession(req, sessions) {
  const token = getCookie(req, CONFIG_SESSION_COOKIE);
  if (!/^[a-f0-9]{64}$/.test(token)) return null;
  const session = sessions.get(token);
  if (!session) return null;
  if (Date.now() - session.lastSeen > SESSION_IDLE_MS) {
    sessions.delete(token);
    return null;
  }
  session.lastSeen = Date.now();
  return session;
}

function verifyPassword(password, encodedHash) {
  const [, salt, expectedHash] = encodedHash.split(":");
  const actualHash = crypto.scryptSync(String(password || ""), Buffer.from(salt, "hex"), 64);
  return crypto.timingSafeEqual(actualHash, Buffer.from(expectedHash, "hex"));
}

function getCookie(req, name) {
  const pair = String(req.headers.cookie || "")
    .split(";")
    .map((item) => item.trim())
    .find((item) => item.startsWith(`${name}=`));
  return pair ? pair.slice(name.length + 1) : "";
}

function sessionCookie(req, config, token = "") {
  const parts = [`${CONFIG_SESSION_COOKIE}=${token}`, "Path=/", "HttpOnly", "SameSite=Lax"];
  if (!token) parts.push("Max-Age=0");
  if (isSecureRequest(req, config)) parts.push("Secure");
  return parts.join("; ");
}

async function handleAppApi(req, res, url, store, config, reportJobQueue) {
  const segments = parsePathSegments(url.pathname, APP_API_PREFIX);

  if (segments.length === 3 && segments[0] === "projects" && segments[2] === "report-links") {
    if (req.method === "GET") return sendJson(res, 200, await store.listReportLinks(segments[1]));
    if (req.method === "POST") {
      const body = await readJsonBody(req);
      return sendJson(res, 201, await store.createReportLink({ ...body, projectName: segments[1] }));
    }
  }
  if (segments.length === 2 && segments[0] === "report-links") {
    if (req.method === "GET") return sendJson(res, 200, await store.getReportLink(segments[1], { enabledOnly: true }));
    if (req.method === "PUT") return sendJson(res, 200, await store.updateReportLink(segments[1], await readJsonBody(req)));
    if (req.method === "DELETE") return sendJson(res, 200, await store.deleteReportLink(segments[1]));
  }

  if (segments.length === 3 && segments[0] === "projects") {
    const [projectName, resource] = [segments[1], segments[2]];
    if (resource === "scheduled-report-collection-test" && req.method === "POST") {
      const body = await readJsonBody(req);
      const schedule = (await store.getScheduledReports(projectName)).find((item) => item.id === body.scheduleId);
      if (!schedule) return sendJson(res, 404, { error: "Schedule draft not found." });
      const projectConfiguration = await store.getProject(projectName);
      const scope = resolveScheduledReportScope(projectConfiguration, schedule);
      if (scope.missingGroups.length || scope.emptyGroups.length || !scope.fetchDeviceIds.length) return sendJson(res, 400, { error: "Schedule contains missing or empty groups or no devices.", scope });
      let result;
      try {
        result = await reportJobQueue.enqueue(`collection-test:${crypto.randomUUID()}`, async () => {
          const { collectGridVisReport } = await import("./gridvis-collector.mjs");
          return collectGridVisReport({ apiOrigin: config.apiOrigin, upstreamHeaders: config.upstreamHeaders, fetchImpl: config.fetchImpl, projectName, deviceIds: scope.fetchDeviceIds, startDate: body.startDate, endDate: body.endDate });
        });
      } catch (error) { return sendJson(res, 400, { error: error.message }); }
      const { buildCalculatedDeviceReadings } = await import("../js/domain/report-calculations.mjs");
      const calculations = buildCalculatedDeviceReadings(result.measurements, {
        selectedDeviceIds: scope.selectedDeviceIds,
        transformerMappings: projectConfiguration.transformerMappings,
        thresholdOverridesByDevice: projectConfiguration.thresholdOverridesByDevice,
      });
      const calculationPreview = calculations.slice(0, 20).map((item) => ({
        deviceId: item.deviceId, capturedAt: item.capturedAt,
        transformerRatio: item.metrics.TRANSFORMATION_RATIO ?? null,
        voltageUnbalance: item.metrics.V_UNBALANCE ?? null,
        currentUnbalance: item.metrics.A_UNBALANCE ?? null,
        htDeviceId: item.transformerMapping?.htDeviceId ?? null,
        lvDeviceId: item.transformerMapping?.lvDeviceId ?? null,
      }));
      return sendJson(res, 200, { scope, complete: result.complete, measurementCount: result.measurements.length, calculatedCount: calculations.length, calculationPreview, eventCount: result.events.length, failures: result.failures, unavailable: result.unavailable, coverageGaps: result.coverageGaps, timeZone: result.timeZone });
    }
    if (resource === "report-runs" && req.method === "GET") return sendJson(res, 200, await store.getReportRuns(projectName));
    if (resource === "schedule-time-preview" && req.method === "POST") {
      const body = await readJsonBody(req);
      try { return sendJson(res, 200, nextReportOccurrence(body)); }
      catch (error) { return sendJson(res, 400, { error: error.message }); }
    }
    if (resource === "scheduled-report-preview" && req.method === "POST") {
      const body = await readJsonBody(req);
      try { return sendJson(res, 200, resolveScheduledReportScope(await store.getProject(projectName), body)); }
      catch (error) { return sendJson(res, 400, { error: error.message }); }
    }
    if (resource === "report-recipients") {
      if (req.method === "GET") return sendJson(res, 200, await store.getReportRecipients(projectName));
      if (req.method === "PUT") return sendJson(res, 200, await store.replaceReportRecipients(projectName, (await readJsonBody(req))?.recipients));
    }
    if (resource === "scheduled-reports") {
      if (req.method === "GET") return sendJson(res, 200, await store.getScheduledReports(projectName));
      if (req.method === "PUT") return sendJson(res, 200, await store.replaceScheduledReports(projectName, (await readJsonBody(req))?.schedules));
    }
    if (resource === "substations") {
      if (req.method === "GET") return sendJson(res, 200, await store.getProject(projectName));
      if (req.method === "POST") return sendJson(res, 201, await store.createSubstation(projectName, (await readJsonBody(req))?.name));
    }
    if (resource === "custom-report-groups" && req.method === "PUT") return sendJson(res, 200, await store.saveCustomReportGroup(projectName, await readJsonBody(req)));
    if (resource === "device-substations" && req.method === "PUT") {
      const body = await readJsonBody(req);
      return sendJson(res, 200, await store.updateSubstationAssignments(projectName, body?.deviceIds, body?.substationId, body?.side));
    }
    if (resource === "device-labels" && req.method === "PUT") {
      const body = await readJsonBody(req);
      return sendJson(res, 200, await store.updateDeviceLabel(projectName, body?.deviceId, body?.label));
    }
    if (resource === "main-intakes") {
      const body = req.method === "GET" ? {} : await readJsonBody(req);
      if (req.method === "POST") return sendJson(res, 201, await store.createMainIntake(projectName, body?.name));
      if (req.method === "PUT") return sendJson(res, 200, await store.updateMainIntakeAssignments(projectName, body?.deviceIds, body?.mainIntakeId, body?.side));
    }
    if (resource === "device-thresholds" && req.method === "PUT") {
      const body = await readJsonBody(req);
      return sendJson(res, 200, await store.replaceDeviceThresholds(projectName, body?.thresholdsByDevice));
    }
    if (resource === "billing-configuration" && req.method === "PUT") {
      const body = await readJsonBody(req);
      return sendJson(res, 200, await store.replaceBillingConfiguration(projectName, body?.configuration));
    }
    if (resource === "transformer-mappings" && req.method === "PUT") {
      const body = await readJsonBody(req);
      return sendJson(res, 200, await store.replaceTransformerMappings(projectName, body?.mappings));
    }
    if (resource === "transformer-sensors" && req.method === "PUT") {
      const body = await readJsonBody(req);
      return sendJson(res, 200, await store.replaceTransformerSensorMappings(projectName, body?.mappings));
    }
  }

  if (segments.length === 4 && segments[0] === "projects" && req.method === "DELETE") {
    if (segments[2] === "custom-report-groups") return sendJson(res, 200, await store.deleteCustomReportGroup(segments[1], segments[3]));
    if (segments[2] === "substations") return sendJson(res, 200, await store.deleteSubstation(segments[1], segments[3]));
    if (segments[2] === "main-intakes") return sendJson(res, 200, await store.deleteMainIntake(segments[1], segments[3]));
  }
  return send(res, 404, "App API route not found.");
}

function hasMatchingOrigin(req, config) {
  const origin = String(req.headers.origin || "");
  if (!origin) return false;
  try {
    const parsed = new URL(origin);
    return parsed.host === req.headers.host && parsed.protocol === (isSecureRequest(req, config) ? "https:" : "http:");
  } catch (_error) {
    return false;
  }
}

function isSecureRequest(req, config) {
  return Boolean(req.socket.encrypted) || (config.trustProxyHttps && req.headers["x-forwarded-proto"] === "https");
}

async function proxyApi(req, res, config) {
  const targetUrl = new URL(req.url, config.apiOrigin);
  return proxyRequest(req, res, config, targetUrl, config.upstreamHeaders);
}

async function proxyRequest(req, res, config, targetUrl, additionalHeaders) {
  const incomingHeaders = { ...req.headers };
  ["host", "origin", "referer", "cookie", "authorization"].forEach((name) => delete incomingHeaders[name]);
  const headers = { ...incomingHeaders, ...additionalHeaders };
  const body = isReadMethod(req.method) ? undefined : req;
  const fetchOptions = { method: req.method, headers, body, redirect: "manual" };
  if (body) fetchOptions.duplex = "half";

  try {
    const upstream = await config.fetchImpl(targetUrl, fetchOptions);
    const responseHeaders = {};
    upstream.headers.forEach((value, key) => {
      if (!["transfer-encoding", "content-encoding", "content-length"].includes(key.toLowerCase())) responseHeaders[key] = value;
    });
    responseHeaders["cache-control"] = "no-store";
    res.writeHead(upstream.status, responseHeaders);
    if (req.method === "HEAD" || !upstream.body) return res.end();
    return Readable.fromWeb(upstream.body).pipe(res);
  } catch (error) {
    return send(res, 502, `Proxy error: ${error.message}`);
  }
}

async function handleDeepHealth(res, config, store) {
  const result = { status: "ok", persistence: "ok", gridvis: "ok" };
  try {
    result.metadata = await store.verify();
  } catch (error) {
    result.status = "degraded";
    result.persistence = error.message;
  }
  try {
    const response = await config.fetchImpl(new URL("/rest/1/projects", config.apiOrigin), {
      method: "GET",
      headers: config.upstreamHeaders,
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
  } catch (error) {
    result.status = "degraded";
    result.gridvis = error.message;
  }
  return sendJson(res, result.status === "ok" ? 200 : 503, result);
}

function serveStatic(req, res, staticRoot, pathnameOverride = "") {
  let pathname = pathnameOverride || new URL(req.url, `http://${req.headers.host || "localhost"}`).pathname;
  if (pathname === "/") pathname = "/index.html";
  const isModule = pathname.startsWith("/js/") && pathname.endsWith(".mjs");
  const isVendorAsset = pathname.startsWith("/vendor/") && pathname.endsWith(".js");
  if (!ROOT_STATIC_FILES.has(pathname) && !isModule && !isVendorAsset) return send(res, 404, "Not found");
  const filePath = safeJoin(staticRoot, pathname);
  if (!filePath) return send(res, 403, "Forbidden");

  fs.stat(filePath, (error, stats) => {
    if (error || !stats.isFile()) return send(res, 404, "Not found");
    res.writeHead(200, {
      "Content-Type": CONTENT_TYPES[path.extname(filePath).toLowerCase()] || "application/octet-stream",
      "Cache-Control": "no-store",
    });
    if (req.method === "HEAD") return res.end();
    return fs.createReadStream(filePath).pipe(res);
  });
}

function safeJoin(root, requestedPath) {
  const normalized = path.normalize(requestedPath).replace(/^(\.\.[/\\])+/, "");
  const resolved = path.resolve(root, `.${normalized.startsWith(path.sep) ? normalized : `${path.sep}${normalized}`}`);
  const relative = path.relative(path.resolve(root), resolved);
  return relative && !relative.startsWith("..") && !path.isAbsolute(relative) ? resolved : null;
}

async function readJsonBody(req) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 1024 * 1024) throw new Error("Request body exceeds 1 MB.");
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch (_error) {
    const error = new Error("Request body must be valid JSON.");
    error.statusCode = 400;
    throw error;
  }
}

function parsePathSegments(pathname, prefix) {
  return pathname.slice(prefix.length).split("/").filter(Boolean).map((segment) => decodeURIComponent(segment));
}

function parseShortReportSlug(pathname) {
  const match = String(pathname || "").match(/^\/r\/([^/]+)\/?$/);
  return match ? decodeURIComponent(match[1]) : "";
}

function isReadMethod(method) {
  return method === "GET" || method === "HEAD";
}

function send(res, status, message) {
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
  res.end(message);
}

function sendJson(res, status, payload) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(payload));
}

module.exports = { createReportServer };
