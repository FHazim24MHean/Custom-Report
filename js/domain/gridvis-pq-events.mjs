export const POWER_QUALITY_EVENT_TYPES = Object.freeze([
  "VoltageOver",
  "VoltageUnder",
  "VoltageOutage",
  "VoltageFastChange",
  "CurrentOver",
  "PowerFailure",
  "PowerRecovery",
]);

const POWER_QUALITY_EVENT_KEYS = new Set(
  POWER_QUALITY_EVENT_TYPES.map(normalizeEventTypeKey)
);

export function normalizeGridVisEvents(payload, defaultDeviceId = "") {
  const list = getEventList(payload);
  return list.flatMap((item) => {
    const deviceId = String(
      item?.devid ??
        item?.deviceId ??
        item?.deviceID ??
        item?.device_id ??
        item?.device?.id ??
        defaultDeviceId ??
        ""
    ).trim();
    const capturedAt = pickFirstDefinedValue(item, [
      "capturedAt",
      "timestamp",
      "time",
      "date",
      "eventTime",
      "startTime",
      "ts",
      "event.timestamp",
      "event.time",
      "event.startTime",
    ]);
    if (!deviceId || capturedAt === "") return [];

    const eventText = pickFirstDefinedValue(item, [
      "event",
      "eventName",
      "name",
      "description",
      "message",
      "status",
      "value",
      "event.name",
      "event.description",
      "details",
    ]);
    const eventType = pickFirstDefinedValue(item, [
      "eventType",
      "type",
      "event.type",
      "event.eventType",
      "valueType.value",
    ]) || eventText;

    return [{
      deviceId,
      capturedAt: normalizeEventTimestamp(capturedAt),
      metrics: {
        Event: String(eventText || eventType || ""),
        EventType: String(eventType || eventText || ""),
        Phase: stringValue(pickFirstDefinedValue(item, [
          "phase",
          "phaseName",
          "input",
          "line",
          "channel",
          "event.phase",
          "valueType.type",
        ])),
        DurationMs: stringValue(pickFirstDefinedValue(item, [
          "durationMs",
          "duration",
          "eventDuration",
          "event.durationMs",
          "event.duration",
        ]) || durationFromEventTimestamps(item.startTime, item.endTime)),
        MinVoltage: stringValue(pickFirstDefinedValue(item, [
          "minVoltage",
          "minimumVoltage",
          "min",
          "low",
          "lowestVoltage",
          "event.minVoltage",
          "metrics.minVoltage",
        ])),
        MaxVoltage: stringValue(pickFirstDefinedValue(item, [
          "maxVoltage",
          "maximumVoltage",
          "max",
          "high",
          "highestVoltage",
          "event.maxVoltage",
          "metrics.maxVoltage",
        ])),
        VoltageSag: stringValue(pickFirstDefinedValue(item, [
          "voltageSag",
          "sag",
          "sagPct",
          "sagPercent",
          "sagPercentage",
          "event.voltageSag",
          "metrics.voltageSag",
        ])),
      },
    }];
  });
}

export function isPowerQualityEvent(eventLike) {
  const eventType = typeof eventLike === "object"
    ? eventLike?.metrics?.EventType || eventLike?.metrics?.Event || eventLike?.eventType || ""
    : eventLike;
  return POWER_QUALITY_EVENT_KEYS.has(normalizeEventTypeKey(eventType));
}

export function collectFailedEventDevices(results, deviceIds) {
  return (Array.isArray(results) ? results : []).flatMap((result, index) => result.status === "rejected"
    ? [{ deviceId: String(deviceIds[index]), message: String(result.reason?.message || "Request failed") }]
    : []);
}

export function calculateRetainedVoltagePercent(minimumVoltage, nominalVoltage) {
  const minimum = finiteNumber(minimumVoltage);
  const nominal = finiteNumber(nominalVoltage);
  if (!Number.isFinite(minimum) || !Number.isFinite(nominal) || minimum < 0 || nominal <= 0) {
    return null;
  }
  return (minimum / nominal) * 100;
}

function getEventList(payload) {
  if (Array.isArray(payload)) return payload;
  for (const candidate of [payload?.event, payload?.events, payload?.data, payload?.items, payload?.value]) {
    if (Array.isArray(candidate)) return candidate;
  }
  return [];
}

function durationFromEventTimestamps(start, end) {
  const startText = String(start ?? "").trim();
  const endText = String(end ?? "").trim();
  if (!/^\d{16,}$/.test(startText) || !/^\d{16,}$/.test(endText)) return "";
  try {
    const difference = BigInt(endText) - BigInt(startText);
    if (difference < 0n) return "";
    return String((difference + 500000n) / 1000000n);
  } catch (_error) {
    return "";
  }
}

function pickFirstDefinedValue(source, candidates) {
  for (const candidate of candidates) {
    const value = getNestedValue(source, candidate);
    if (value !== null && value !== undefined && String(value).trim() !== "") return value;
  }
  return "";
}

function getNestedValue(source, path) {
  return String(path || "").split(".").reduce((current, key) => {
    if (current === null || current === undefined) return undefined;
    return current[key];
  }, source);
}

function stringValue(value) {
  return value === null || value === undefined ? "" : String(value);
}

function normalizeEventTimestamp(value) {
  const text = String(value ?? "").trim();
  if (!/^\d+$/.test(text)) return text;
  try {
    const raw = BigInt(text);
    let milliseconds;
    if (text.length >= 16) milliseconds = raw / 1000000n;
    else if (text.length >= 13) milliseconds = raw;
    else milliseconds = raw * 1000n;
    const numeric = Number(milliseconds);
    if (!Number.isFinite(numeric)) return text;
    const date = new Date(numeric);
    return Number.isNaN(date.getTime()) ? text : date.toISOString();
  } catch (_error) {
    return text;
  }
}

function normalizeEventTypeKey(value) {
  return String(value || "").trim().replace(/[^a-z0-9]/gi, "").toUpperCase();
}

function finiteNumber(value) {
  if (value === null || value === undefined || String(value).trim() === "") return Number.NaN;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : Number.NaN;
}
