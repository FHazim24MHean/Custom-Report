"use strict";

const ExcelJS = require("../vendor/exceljs.min.js");
const { jsPDF } = require("../vendor/jspdf.umd.min.js");
require("../vendor/jspdf.plugin.autotable.min.js").applyPlugin(jsPDF);

const colors = { "value-fail": "FFF2F2", "value-warn": "FFEB66", "value-pass": "EDFEF3", "device-compliant": "DCFCE7" };
function cellColor(value) {
  const classes = String(value || "").split(/\s+/);
  for (const name of ["value-fail", "value-warn", "device-compliant", "value-pass"]) if (classes.includes(name)) return colors[name];
  return "FFFFFF";
}
function validateReport(report) {
  if (!report || !Array.isArray(report.devices) || !report.devices.length || report.devices.length > 100) throw new Error("Expected between 1 and 100 report devices.");
  let count = 0;
  for (const device of report.devices) {
    if (!Array.isArray(device.sections) || device.sections.length > 6) throw new Error("Invalid report sections.");
    for (const section of device.sections) {
      if (!Array.isArray(section.columns) || !section.columns.length || section.columns.length > 30 || !Array.isArray(section.rows)) throw new Error("Invalid report table.");
      count += section.rows.length;
      if (section.columns.some((c) => typeof c !== "string" || c.length > 100) || section.rows.some((r) => !r || typeof r !== "object" || section.columns.some((c) => String(r[c] ?? "").length > 2000))) throw new Error("Invalid report cell.");
    }
  }
  if (count > 5000) throw new Error("Report exceeds 5000 rows.");
}
function sectionsFor(device, role) { return device.sections.filter((section) => section.role === role && section.rows.length); }
function title(report, device, section) { return ["Electrical System Report", report.project || "Project", device.label || device.id || "Device", section].join(" | "); }
function safeText(value) { return String(value ?? "").slice(0, 2000); }

function renderPdf(report) {
  validateReport(report);
  const doc = new jsPDF({ orientation: "landscape", unit: "pt", format: "a4" });
  let pageStarted = false;
  for (const device of report.devices) {
    for (const role of ["table", "analytics"]) {
      const sections = sectionsFor(device, role);
      if (!sections.length) continue;
      if (pageStarted) doc.addPage();
      pageStarted = true;
      doc.setFontSize(10); doc.text(title(report, device, role === "table" ? "Report" : "Analytics"), 20, 20, { maxWidth: 800 });
      let y = 33;
      for (const section of sections) {
        if (section.title) { doc.setFontSize(8); doc.text(safeText(section.title), 20, y + 8); y += 13; }
        const body = [];
        if (section.standard) body.push(section.columns.map((column) => safeText(section.standard[column])));
        for (const row of section.rows) body.push(section.columns.map((column) => safeText(row[column])));
        doc.autoTable({ startY: y, margin: { left: 20, right: 20, top: 25, bottom: 25 }, head: [section.columns], body,
          styles: { fontSize: 6, cellPadding: 2, overflow: "linebreak" }, headStyles: { fillColor: [218, 233, 244], textColor: [20, 40, 50] },
          didParseCell(data) {
            if (data.section !== "body") return;
            if (section.standard && data.row.index === 0) { data.cell.styles.fillColor = [220, 239, 210]; return; }
            const row = section.rows[data.row.index - (section.standard ? 1 : 0)];
            const color = cellColor(row?._cellClasses?.[section.columns[data.column.index]]);
            data.cell.styles.fillColor = [0, 2, 4].map((i) => parseInt(color.slice(i, i + 2), 16));
          } });
        y = doc.lastAutoTable.finalY + 10;
      }
    }
  }
  if (!pageStarted) throw new Error("No report rows are available.");
  return Buffer.from(doc.output("arraybuffer"));
}

async function renderExcel(report) {
  validateReport(report);
  const workbook = new ExcelJS.Workbook();
  let sheetNumber = 0;
  for (const device of report.devices) for (const role of ["table", "analytics"]) {
    const sections = sectionsFor(device, role);
    if (!sections.length) continue;
    const sheet = workbook.addWorksheet(`${++sheetNumber} ${role === "table" ? "Report" : "Analytics"}`);
    sheet.addRow([title(report, device, role)]).font = { bold: true, size: 12 };
    for (const section of sections) {
      if (section.title) sheet.addRow([safeText(section.title)]).font = { bold: true };
      const header = sheet.addRow(section.columns);
      header.eachCell((cell) => { cell.font = { bold: true }; cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFDCEBF4" } }; });
      if (section.standard) {
        const standard = sheet.addRow(section.columns.map((column) => safeText(section.standard[column])));
        standard.eachCell((cell) => { cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFDCF0D2" } }; });
      }
      for (const item of section.rows) {
        const row = sheet.addRow(section.columns.map((column) => safeText(item[column])));
        row.eachCell((cell, index) => { cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: `FF${cellColor(item._cellClasses?.[section.columns[index - 1]])}` } }; cell.alignment = { wrapText: true, vertical: "top" }; });
      }
      section.columns.forEach((column, index) => { sheet.getColumn(index + 1).width = Math.max(sheet.getColumn(index + 1).width || 0, Math.min(36, Math.max(14, column.length + 3))); });
      sheet.addRow([]);
    }
    sheet.pageSetup = { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
  }
  if (!sheetNumber) throw new Error("No report rows are available.");
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

module.exports = { renderPdf, renderExcel };
