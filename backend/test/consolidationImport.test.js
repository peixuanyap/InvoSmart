import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  parseCsv,
  parseAmount,
  parseDate,
  parseTaxType,
  rowsFromTable,
  parseImport,
  buildTemplate,
  TEMPLATE_COLUMNS,
} from "../src/services/consolidationImport.js";

describe("parseCsv", () => {
  it("handles quotes, escaped quotes, CRLF and a BOM", () => {
    const rows = parseCsv('﻿a,b\r\n"x, y","say ""hi"""\r\n');
    assert.deepEqual(rows, [["a", "b"], ["x, y", 'say "hi"']]);
  });
});

describe("value parsers", () => {
  it("reads amounts with RM and thousands separators", () => {
    assert.equal(parseAmount("RM 1,200.50"), 1200.5);
    assert.equal(parseAmount(""), null);
    assert.ok(Number.isNaN(parseAmount("abc")));
  });

  it("reads ISO, day-first and Excel serial dates", () => {
    assert.equal(parseDate("2026-9-5"), "2026-09-05");
    assert.equal(parseDate("05/09/2026"), "2026-09-05");
    assert.equal(parseDate(46270), "2026-09-05");
    assert.equal(parseDate(new Date(Date.UTC(2026, 8, 5))), "2026-09-05");
  });

  it("maps tax names to LHDN codes", () => {
    assert.equal(parseTaxType("Service tax"), "02");
    assert.equal(parseTaxType("sales"), "01");
    assert.equal(parseTaxType("1"), "01");
    assert.equal(parseTaxType(""), "06");
    assert.equal(parseTaxType("Exempt"), "E");
  });
});

describe("rowsFromTable", () => {
  it("matches loose headers and computes a missing tax amount", () => {
    const rows = rowsFromTable([
      ["Date", "Receipt No", "Amount", "Tax rate", "Outlet"],
      ["2026-09-01", "R1", "100", "8", "KL"],
      ["", "", "", "", ""],
    ]);
    assert.deepEqual(rows, [
      {
        entryDate: "2026-09-01", refFrom: "R1", refTo: null, description: null,
        amountExcl: 100, taxType: "06", taxRate: 8, taxAmount: 8, branch: "KL", source: "csv",
      },
    ]);
  });

  it("explains which columns are missing", () => {
    assert.throws(() => rowsFromTable([["Date", "Notes"]]), /Receipt no\. from/);
  });
});

describe("template round trip", () => {
  it("the CSV template has the documented headers", async () => {
    const csv = (await buildTemplate("csv")).toString();
    assert.equal(csv.trim(), TEMPLATE_COLUMNS.map((c) => c.header).join(","));
  });

  it("a filled XLSX template imports", async () => {
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await buildTemplate("xlsx"));
    wb.worksheets[0].addRow(["2026-09-03", "R10", "R12", "", 30, "02", 8, 2.4, ""]);
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    const rows = await parseImport(buf, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "t.xlsx");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].refTo, "R12");
    assert.equal(rows[0].taxAmount, 2.4);
  });
});
