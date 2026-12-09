export const REPORT_DEVICE_GROUP_FILTERS = new Set([
  "all",
  "unassigned",
  "substation",
  "main-intake",
]);

export function normalizeReportDeviceGroupFilter(value) {
  const normalized = String(value || "").trim().toLowerCase();
  return REPORT_DEVICE_GROUP_FILTERS.has(normalized) ? normalized : "all";
}

export function getReportDeviceGroupType(
  deviceId,
  substationAssignments = {},
  mainIntakeAssignments = {}
) {
  const key = String(deviceId || "").trim();
  if (String(mainIntakeAssignments?.[key]?.mainIntakeId || "").trim()) {
    return "main-intake";
  }
  if (String(substationAssignments?.[key]?.substationId || "").trim()) {
    return "substation";
  }
  return "unassigned";
}

export function getReportDeviceNameType(device) {
  const name = String(device?.name || "").trim().toUpperCase();
  const match = name.match(/^[^-_]+[-_]([A-Z]{2,})\d*(?:[-_]|$)/);
  return match ? match[1] : "";
}

export function filterReportDevicesBySide(devices, filterValue, substationAssignments = {}, mainIntakeAssignments = {}) {
  const filter = String(filterValue || "all").trim().toUpperCase();
  if (!["HT", "LV", "UNASSIGNED"].includes(filter)) return [...(Array.isArray(devices) ? devices : [])];
  return (Array.isArray(devices) ? devices : []).filter((device) => {
    const id = String(device?.devid || "").trim();
    const group = getReportDeviceGroupType(id, substationAssignments, mainIntakeAssignments);
    const assignment = group === "main-intake" ? mainIntakeAssignments[id] : group === "substation" ? substationAssignments[id] : null;
    const rawSide = String(assignment?.side || "").trim().toUpperCase();
    const type = getReportDeviceNameType(device);
    const side = ["HT", "LV"].includes(rawSide) ? rawSide
      : type ? (["HVT", "HVF"].includes(type) ? "HT" : "LV") : "UNASSIGNED";
    return side === filter;
  });
}

export function filterReportDevicesByGroupType(
  devices,
  filterValue,
  substationAssignments = {},
  mainIntakeAssignments = {}
) {
  const filter = normalizeReportDeviceGroupFilter(filterValue);
  const safeDevices = Array.isArray(devices) ? devices : [];
  if (filter === "all") return [...safeDevices];

  return safeDevices.filter((device) => {
    const key = String(device?.devid || "").trim();
    const inSubstation = Boolean(String(substationAssignments?.[key]?.substationId || "").trim());
    const inMainIntake = Boolean(String(mainIntakeAssignments?.[key]?.mainIntakeId || "").trim());
    if (filter === "substation") return inSubstation;
    if (filter === "main-intake") return inMainIntake;
    return !inSubstation && !inMainIntake;
  });
}
export function groupDeviceTablesByDate(deviceTables) {
  const groups = new Map();
  for (const table of Array.isArray(deviceTables) ? deviceTables : []) {
    for (const row of Array.isArray(table?.rows) ? table.rows : []) {
      const date = String(row?._capturedAt || row?.Date || "").slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
      if (!groups.has(date)) groups.set(date, new Map());
      const devices = groups.get(date);
      const id = String(table.deviceId || "");
      if (!devices.has(id)) devices.set(id, { ...table, deviceId: id, rows: [] });
      devices.get(id).rows.push(row);
    }
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([date, devices]) => ({ date, deviceTables: [...devices.values()] }));
}

