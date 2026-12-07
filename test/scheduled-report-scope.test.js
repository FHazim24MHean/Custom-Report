const test = require("node:test");
const assert = require("node:assert/strict");
const { resolveScheduledReportScope } = require("../lib/scheduled-report-scope");

const project = {
  substations: [{ id: "s1", name: "SS1" }, { id: "empty", name: "Empty" }],
  mainIntakes: [{ id: "m1", name: "Intake" }],
  deviceAssignments: [{ deviceId: "ht1", substationId: "s1" }, { deviceId: "lv1", substationId: "s1" }],
  mainIntakeAssignments: [{ deviceId: "ht2", mainIntakeId: "m1" }],
  transformerMappings: [{ htDeviceId: "ht1", lvDeviceId: "lv1" }, { htDeviceId: "ht2", lvDeviceId: "lv2" }],
};

test("adds a mapped LV as supporting data without adding a report row", () => {
  const result = resolveScheduledReportScope(project, { scopeType: "devices", scopeIds: ["ht1", "ht1"] });
  assert.deepEqual(result.selectedDeviceIds, ["ht1"]);
  assert.deepEqual(result.supportingDeviceIds, ["lv1"]);
  assert.deepEqual(result.fetchDeviceIds, ["ht1", "lv1"]);
  assert.deepEqual(result.transformerPairs, [{ htDeviceId: "ht1", lvDeviceId: "lv1" }]);
  assert.equal(result.deviceAvailabilityChecked, false);
});

test("resolves groups, avoids duplicate supporting rows and flags missing or empty groups", () => {
  const result = resolveScheduledReportScope(project, { scopeType: "substations", scopeIds: ["s1", "empty", "missing"] });
  assert.deepEqual(result.selectedDeviceIds, ["ht1", "lv1"]);
  assert.deepEqual(result.supportingDeviceIds, []);
  assert.deepEqual(result.missingGroups, ["missing"]);
  assert.deepEqual(result.emptyGroups, [{ id: "empty", name: "Empty" }]);
  assert.deepEqual(resolveScheduledReportScope(project, { scopeType: "main-intakes", scopeIds: ["m1"] }).fetchDeviceIds, ["ht2", "lv2"]);
  assert.throws(() => resolveScheduledReportScope(project, { scopeType: "devices", scopeIds: [] }));
});
