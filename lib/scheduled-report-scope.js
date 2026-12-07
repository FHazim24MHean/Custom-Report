"use strict";

function resolveScheduledReportScope(configuration, scope) {
  const config = configuration || {};
  const kind = String(scope?.scopeType || "");
  const ids = Array.isArray(scope?.scopeIds) ? [...new Set(scope.scopeIds.map(String).map((id) => id.trim()).filter(Boolean))] : [];
  if (!["devices", "substations", "main-intakes"].includes(kind) || !ids.length || ids.length > 500) throw new Error("Select at least one valid device or group.");
  const missingGroups = [];
  const emptyGroups = [];
  const selected = new Set();
  if (kind === "devices") ids.forEach((id) => selected.add(id));
  else {
    const substation = kind === "substations";
    const groups = substation ? config.substations || [] : config.mainIntakes || [];
    const assignments = substation ? config.deviceAssignments || [] : config.mainIntakeAssignments || [];
    const property = substation ? "substationId" : "mainIntakeId";
    for (const id of ids) {
      const group = groups.find((item) => String(item.id) === id);
      if (!group) { missingGroups.push(id); continue; }
      const members = assignments.filter((entry) => String(entry[property]) === id && String(entry.deviceId || "").trim());
      if (!members.length) emptyGroups.push({ id, name: String(group.name || id) });
      members.forEach((entry) => selected.add(String(entry.deviceId)));
    }
  }
  const pairs = (config.transformerMappings || []).filter((mapping) => selected.has(String(mapping.htDeviceId || "")) && mapping.lvDeviceId).map((mapping) => ({ htDeviceId: String(mapping.htDeviceId), lvDeviceId: String(mapping.lvDeviceId) }));
  const supporting = [...new Set(pairs.map((pair) => pair.lvDeviceId).filter((id) => !selected.has(id)))];
  const selectedDeviceIds = [...selected];
  return { selectedDeviceIds, supportingDeviceIds: supporting, fetchDeviceIds: [...selectedDeviceIds, ...supporting], transformerPairs: pairs, missingGroups, emptyGroups, deviceAvailabilityChecked: false };
}

module.exports = { resolveScheduledReportScope };
