import { test } from "node:test";
import assert from "node:assert/strict";
import { nextNumber, periodStem, cleanPrefix } from "../src/services/documentNumber.js";

// 22 Dec 2026, 23:30 in Malaysia = 15:30 UTC; 23 Dec 01:00 in Malaysia = 22 Dec 17:00 UTC.
const late = new Date("2026-12-22T15:30:00Z");
const pastMidnight = new Date("2026-12-22T17:00:00Z");

test("each format, numbered from the highest used in its period", () => {
  const used = ["INV-2026-0007", "INV-2026-0012", "INV-2025-0099", "INV-202612-0003", "20261222-0002", "CN-2026-0050"];
  assert.equal(nextNumber("PREFIX-YYYY-NNNN", "INV", used, late).invoiceNumber, "INV-2026-0013");
  assert.equal(nextNumber("PREFIX-YYYYMM-NNNN", "INV", used, late).invoiceNumber, "INV-202612-0004");
  assert.equal(nextNumber("YYYYMMDD-NNNN", "INV", used, late).invoiceNumber, "20261222-0003");
  // INV-NNNN does not count INV-2026-0012 as number 12.
  assert.equal(nextNumber("PREFIX-NNNN", "INV", used, late).invoiceNumber, "INV-0001");
  assert.equal(nextNumber("PREFIX-YYYY-NNNN", "SB", used, late).invoiceNumber, "SB-2026-0001");
});

test("the date is the Malaysian one, whatever the server's clock zone", () => {
  assert.equal(periodStem("YYYYMMDD-NNNN", "INV", pastMidnight), "20261223-");
  assert.equal(periodStem("YYYYMMDD-NNNN", "INV", late), "20261222-");
});

test("a typed prefix keeps letters and digits only", () => {
  assert.equal(cleanPrefix(" inv_% "), "INV");
  assert.equal(cleanPrefix("ABCDEFGHIJKL"), "ABCDEFGHIJ");
});
