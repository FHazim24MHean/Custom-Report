import test from "node:test";
import assert from "node:assert/strict";

import {
  groupDeviceTablesByDate,
  getReportDeviceNameType,
  filterReportDevicesByGroupType,
  filterReportDevicesBySide,
  getReportDeviceGroupType,
  normalizeReportDeviceGroupFilter,
} from "../js/domain/report-device-filter.mjs";

test("groups main-intake readings by date without mixing mapped devices or dates", () => {
  const grouped = groupDeviceTablesByDate([
    { deviceId: "ht", rows: [{ _capturedAt: "2026-11-02 00:00:00", V1: 33000 }, { _capturedAt: "2026-11-01 00:00:00", V1: 32000 }] },
    { deviceId: "lv", rows: [{ _capturedAt: "2026-11-01 00:00:00", V1: 11000 }] },
  ]);
  assert.deepEqual(grouped.map((group) => group.date), ["2026-11-01", "2026-11-02"]);
  assert.deepEqual(grouped[0].deviceTables.map((table) => table.deviceId), ["ht", "lv"]);
  assert.equal(grouped[0].deviceTables[0].rows[0].V1, 32000);
  assert.deepEqual(grouped[1].deviceTables.map((table) => table.deviceId), ["ht"]);
});

const devices = [
  { devid: "1", name: "Unassigned" },
  { devid: "2", name: "Substation" },
  { devid: "3", name: "Main Intake" },
  { devid: "4", name: "Main Intake precedence" },
];
const substations = {
  2: { substationId: "ss1" },
  4: { substationId: "ss2" },
};
const mainIntakes = {
  3: { mainIntakeId: "mi1" },
  4: { mainIntakeId: "mi2" },
};

test("filters explicitly assigned sides with main-intake precedence", () => {
  const sub = { 2: { substationId: "ss1", side: "HT" }, 4: { substationId: "ss2", side: "HT" } };
  const intake = { 3: { mainIntakeId: "mi1", side: "LV" }, 4: { mainIntakeId: "mi2", side: "LV" } };
  assert.deepEqual(filterReportDevicesBySide(devices, "HT", sub, intake).map((device) => device.devid), ["2"]);
  assert.deepEqual(filterReportDevicesBySide(devices, "LV", sub, intake).map((device) => device.devid), ["3", "4"]);
  assert.deepEqual(filterReportDevicesBySide(devices, "unassigned", sub, intake).map((device) => device.devid), ["1"]);
});

test("discovers name categories and infers sides only when not assigned", () => {
  const named = [
    { devid: "1", name: "SS15-HVT-0001" },
    { devid: "2", name: "SS15-HVF-0003" },
    { devid: "3", name: "SS15-LVF-0001" },
    { devid: "4", name: "Unknown device" },
    { devid: "5", name: "SS15-TX1-0001" },
  ];
  assert.equal(getReportDeviceNameType(named[0]), "HVT");
  assert.equal(getReportDeviceNameType(named[4]), "TX");
  assert.deepEqual(filterReportDevicesBySide(named, "HT").map((d) => d.devid), ["1", "2"]);
  assert.deepEqual(filterReportDevicesBySide(named, "LV").map((d) => d.devid), ["3", "5"]);
  assert.deepEqual(filterReportDevicesBySide(named, "unassigned").map((d) => d.devid), ["4"]);
  assert.deepEqual(filterReportDevicesBySide(named, "LV", { 1: { substationId: "ss", side: "LV" } }).map((d) => d.devid), ["1", "3", "5"]);
});

test("classifies report devices with Main Intake taking precedence", () => {
  assert.equal(getReportDeviceGroupType("1", substations, mainIntakes), "unassigned");
  assert.equal(getReportDeviceGroupType("2", substations, mainIntakes), "substation");
  assert.equal(getReportDeviceGroupType("3", substations, mainIntakes), "main-intake");
  assert.equal(getReportDeviceGroupType("4", substations, mainIntakes), "main-intake");
});

test("filters the report device list by assignment category", () => {
  assert.deepEqual(
    filterReportDevicesByGroupType(devices, "substation", substations, mainIntakes)
      .map((device) => device.devid),
    ["2", "4"]
  );
  assert.deepEqual(
    filterReportDevicesByGroupType(devices, "main-intake", substations, mainIntakes)
      .map((device) => device.devid),
    ["3", "4"]
  );
  assert.deepEqual(
    filterReportDevicesByGroupType(devices, "unassigned", substations, mainIntakes)
      .map((device) => device.devid),
    ["1"]
  );
});

test("falls back to all devices for unknown filter values", () => {
  assert.equal(normalizeReportDeviceGroupFilter("invalid"), "all");
  assert.equal(filterReportDevicesByGroupType(devices, "invalid").length, devices.length);
});
