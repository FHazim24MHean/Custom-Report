import test from "node:test";
import assert from "node:assert/strict";
import { planHistoricalDataExport } from "../js/domain/historical-data-export.mjs";

test("plans historical value requests for every selected device", () => {
  const descriptions = new Map([
    ["101", [
      { value: "U_Effective", type: "L1", unit: "V" },
      { value: "U_Effective", type: "L1", unit: "V" },
      { value: "U_Effective", type: "L2", unit: "V" },
    ]],
    ["202", [{ value: "U_Effective", type: "L1", unit: "V" }]],
    ["303", []],
  ]);

  const plan = planHistoricalDataExport(["101", "202", "303", "101"], descriptions);
  assert.deepEqual(plan.requests.map(({ deviceId, requestSpec }) =>
    `${deviceId}:${requestSpec.queryValue}:${requestSpec.phase}`
  ), ["101:U_Effective:L1", "101:U_Effective:L2", "202:U_Effective:L1"]);
  assert.deepEqual(plan.unavailableDeviceIds, ["303"]);
});
