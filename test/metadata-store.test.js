const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { MetadataStore } = require("../lib/metadata-store");

test("custom groups overlap and can be shared by multiple links", async (t) => {
  const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), "report-groups-"));
  t.after(() => fs.promises.rm(directory, { recursive: true, force: true }));
  const store = new MetadataStore(path.join(directory, "metadata.json"));
  let project = await store.saveCustomReportGroup("A", { name: "Production", deviceIds: ["1", "2", "2"] });
  const id = project.customReportGroups[0].id;
  project = await store.saveCustomReportGroup("A", { name: "Energy", deviceIds: ["2", "3"] });
  assert.deepEqual(project.customReportGroups[0].deviceIds, ["1", "2"]);
  assert.deepEqual(project.customReportGroups[1].deviceIds, ["2", "3"]);
  for (const slug of ["daily", "weekly"]) await store.createReportLink({ slug, projectName: "A", groupType: "custom", groupId: id, range: "today" });
  assert.equal((await store.getReportLink("daily")).side, "ALL");
  await store.saveCustomReportGroup("A", { id, name: "Updated", deviceIds: ["3"] });
  assert.equal((await store.getReportLink("weekly")).groupName, "Updated");
  await assert.rejects(store.deleteCustomReportGroup("A", id), /referencing/);
  assert.equal((await store.getProject("B")).customReportGroups.length, 0);
});

test("persists project groups, thresholds, transformer mappings, and billing configuration", async (t) => {
  const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), "custom-report-store-"));
  t.after(() => fs.promises.rm(directory, { recursive: true, force: true }));
  const store = new MetadataStore(path.join(directory, "metadata.json"));

  const withSubstation = await store.createSubstation("Project A", "SS12");
  const substationId = withSubstation.substations[0].id;
  await store.updateSubstationAssignments("Project A", ["101"], substationId, "HT");
  await store.replaceDeviceThresholds("Project A", {
    101: { POWER_FACTOR: { min: 0.9, max: 1 } },
  });
  await store.replaceTransformerMappings("Project A", [
    { htDeviceId: "101", lvDeviceId: "102", label: "TX1", ratedKva: 1000 },
  ]);
  await store.replaceTransformerSensorMappings("Project A", [
    { deviceId: "101", temperatureDeviceId: "201", pressureDeviceId: "202" },
  ]);
  await store.replaceTransformerSensorMappings("Project B", [
    { deviceId: "101", temperatureDeviceId: "301" },
  ]);
  await store.replaceBillingConfiguration("Project A", {
    tariffName: "C1 ToU",
    currency: "MYR",
    useTou: true,
    flatEnergyRate: 0.345,
    peakEnergyRate: 0.42,
    offPeakEnergyRate: 0.28,
    demandRate: 43.6,
    afaRateSen: -0.47,
    peakStartTime: "08:00",
    peakEndTime: "22:00",
    peakDays: [1, 2, 3, 4, 5],
  });

  const project = await store.getProject("Project A");
  assert.equal(project.deviceAssignments[0].side, "HT");
  assert.deepEqual(project.thresholdOverridesByDevice[101].POWER_FACTOR, { min: 0.9, max: 1 });
  assert.equal(project.transformerMappings[0].label, "TX1");
  assert.equal(project.transformerMappings[0].ratedKva, 1000);
  const shared = await store.replaceTransformerMappings("Project A", [{ htDeviceId: "101", lvDeviceId: "102", ratedKva: 1000 }, { htDeviceId: "101", lvDeviceId: "103", ratedKva: 500 }]);
  assert.equal(shared.transformerMappings.length, 2);
  await assert.rejects(store.replaceTransformerMappings("Project A", [{ htDeviceId: "101", lvDeviceId: "102" }, { htDeviceId: "104", lvDeviceId: "102" }]), /LV device/);
  await assert.rejects(store.replaceTransformerMappings("Project A", [{ htDeviceId: "101", lvDeviceId: "102", ratedKva: -1 }]), /positive/);
  assert.deepEqual(project.transformerSensorMappings, [{ deviceId: "101", temperatureDeviceId: "201", pressureDeviceId: "202" }]);
  assert.equal((await store.getProject("Project B")).transformerSensorMappings[0].temperatureDeviceId, "301");
  await assert.rejects(store.replaceTransformerSensorMappings("Project A", [{ deviceId: "101" }]), /at least one sensor/);
  assert.deepEqual(project.billingConfiguration, {
    tariffName: "C1 ToU",
    currency: "MYR",
    useTou: true,
    flatEnergyRate: 0.345,
    peakEnergyRate: 0.42,
    offPeakEnergyRate: 0.28,
    exportRate: 0,
    demandRate: 43.6,
    fixedCharge: 0,
    minimumCharge: 0,
    taxPercent: 0,
    afaRateSen: -0.47,
    peakStartTime: "08:00",
    peakEndTime: "22:00",
    peakDays: [1, 2, 3, 4, 5],
  });
});

test("recovers the previous valid metadata file when the primary JSON is corrupt", async (t) => {
  const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), "custom-report-recovery-"));
  t.after(() => fs.promises.rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, "metadata.json");
  const store = new MetadataStore(filePath);

  await store.createSubstation("Project A", "SS1");
  await store.createSubstation("Project A", "SS2");
  await fs.promises.writeFile(filePath, "{invalid", "utf8");

  const recovered = await store.getProject("Project A");
  assert.deepEqual(recovered.substations.map((item) => item.name), ["SS1"]);
  assert.doesNotThrow(() => JSON.parse(fs.readFileSync(filePath, "utf8")));
});

test("recovers the backup when an interrupted replacement leaves no primary file", async (t) => {
  const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), "custom-report-missing-primary-"));
  t.after(() => fs.promises.rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, "metadata.json");
  const store = new MetadataStore(filePath);

  await store.createSubstation("Project A", "SS1");
  await store.createSubstation("Project A", "SS2");
  await fs.promises.rm(filePath);

  const recovered = await store.getProject("Project A");
  assert.deepEqual(recovered.substations.map((item) => item.name), ["SS1"]);
  assert.equal(fs.existsSync(filePath), true);
});

test("accepts the extended calendar ranges for saved report links", async (t) => {
  const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), "custom-report-ranges-"));
  t.after(() => fs.promises.rm(directory, { recursive: true, force: true }));
  const store = new MetadataStore(path.join(directory, "metadata.json"));
  const project = await store.createSubstation("Project A", "SS1");
  const groupId = project.substations[0].id;

  for (const range of ["thismonth", "lastmonth", "last6"]) {
    const link = await store.createReportLink({
      slug: `ss1-${range}`,
      projectName: "Project A",
      groupType: "substation",
      groupId,
      side: "HT",
      range,
      reportType: "histvalues",
    });
    assert.equal(link.range, range);
  }
});
