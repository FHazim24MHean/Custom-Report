const test = require("node:test");
const assert = require("node:assert/strict");
const ExcelJS = require("../vendor/exceljs.min.js");
const { renderPdf, renderExcel } = require("../lib/server-report-renderer");

const report = { project: "Test", devices: ["Meter A", "Meter B"].map((label) => ({
  label, sections: [
    { role: "table", title: "Substation", columns: ["Device", "Voltage"], standard: { Device: "Standard", Voltage: "376-440V" }, rows: [{ Device: label, Voltage: "450V", _cellClasses: { Voltage: "value-fail" } }] },
    { role: "analytics", title: "Metric Health", columns: ["Parameter", "Failed"], rows: [{ Parameter: "Voltage", Failed: 1 }] },
  ],
})) };

test("server PDF starts separate report and analytics pages per device", () => {
  const pdf = renderPdf(report);
  assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
  assert.equal((pdf.toString("latin1").match(/\/Type\s*\/Page\b/g) || []).length, 4);
});

test("server Excel contains separate device report and analytics sheets", async () => {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await renderExcel(report));
  assert.equal(workbook.worksheets.length, 4);
  assert.equal(workbook.worksheets[0].getCell("B5").value, "450V");
  assert.equal(workbook.worksheets[0].getCell("B5").fill.fgColor.argb, "FFFFF2F2");
  assert.equal(workbook.worksheets[1].getCell("A4").value, "Voltage");
});

test("server report renderer rejects excessive input", () => {
  assert.throws(() => renderPdf({ devices: Array(101).fill({ sections: [] }) }), /between 1 and 100/);
});
