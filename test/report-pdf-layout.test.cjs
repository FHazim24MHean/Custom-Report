"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { jsPDF } = require("../vendor/jspdf.umd.min.js");
require("../vendor/jspdf.plugin.autotable.min.js").applyPlugin(jsPDF);

test("combined report PDF uses the compact reference table", () => {
  const source = fs.readFileSync(require.resolve("../app.mjs"), "utf8");
  const getFunction = (name) => {
    const start = source.indexOf(`function ${name}(`);
    assert.notEqual(start, -1, `Missing ${name}`);
    const end = source.indexOf("\nfunction ", start + 1);
    assert.notEqual(end, -1, `Missing function boundary for ${name}`);
    return source.slice(start, end);
  };
  const functions = [
    "renderPdfDocumentHeader", "ensurePdfPageSpace", "renderPdfDatasetSection",
    "getPdfDatasetSectionTitle", "buildPdfDatasetRowsWithStandardRow",
    "buildPdfDatasetBodyRows", "getPdfColumnStyles", "getConditionalCellStyle",
    "getGroupedExportColumnName",
  ];
  const context = {
    state: { projectName: "Fixture", selectedTimeRange: "last7" },
    getTableStandardRow: () => ({ Device: "Standard", "HV Voltage": "10.45-11.55 kV", _isStandardRow: true }),
  };
  vm.createContext(context);
  vm.runInContext(functions.map(getFunction).join("\n"), context);
  const columns = ["Substation", "Device", "Date", "LV Voltage", "HV Voltage", "Load", "LV Power Factor", "LV Voltage Unbalance", "LV Current Unbalance", "TX Temperature", "TX Pressure"];
  const rows = Array.from({ length: 40 }, (_, i) => ({
    Substation: "SS1", Device: `TX${i + 1}`, Date: "2026-11-01",
    "LV Voltage": "415V (Direct)", "HV Voltage": "11kV (Direct)", Load: "50%",
    "LV Power Factor": "0.95", "LV Voltage Unbalance": "0.5%", "LV Current Unbalance": "1%",
    "TX Temperature": "40 degC", "TX Pressure": "12 mbar",
    _cellClasses: { "HV Voltage": "value-pass", Load: "value-warn" },
  }));
  const doc = new jsPDF({ orientation: "portrait", unit: "pt", format: "a4" });
  context.renderPdfDatasetSection(doc, { columns, rows, hideSectionTitle: true }, context.renderPdfDocumentHeader(doc), { isFirstSection: true });
  assert.equal(doc.internal.getNumberOfPages(), 1);
  assert.equal(doc.lastAutoTable.body.length, 41);
  assert.deepEqual(doc.lastAutoTable.body[0].cells[1].text, ["Standard"]);
  if (process.env.REPORT_LAYOUT_PREVIEW) fs.writeFileSync(process.env.REPORT_LAYOUT_PREVIEW, Buffer.from(doc.output("arraybuffer")));
});
