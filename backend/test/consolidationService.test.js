import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  deadlineFor,
  monthBounds,
  normaliseMonth,
  phaseFor,
  excludedActivityFor,
  parseRef,
  validateEntries,
  statusFromIssues,
  summarise,
  groupEntries,
  lineDescription,
  buildInvoicePayload,
} from "../src/services/consolidationService.js";

/** A KL wall-clock instant (UTC+8) as a Date. */
const kl = (iso) => new Date(`${iso}+08:00`);

const batch = (over = {}) => ({
  id: 1,
  period_month: "2026-09-01",
  type: "public_sales",
  status: "open",
  grouping: "range",
  branch: null,
  ...over,
});

let nextId = 1;
const entry = (over = {}) => ({
  id: nextId++,
  entry_date: "2026-09-10",
  ref_from: "R0001",
  ref_to: null,
  description: null,
  amount_excl: 100,
  tax_type: "01",
  tax_rate: 10,
  tax_amount: 10,
  branch: null,
  status: "ok",
  ...over,
});

const codes = (issues) => issues.map((i) => i.code).sort();

describe("months and deadlines", () => {
  it("normalises month input", () => {
    assert.equal(normaliseMonth("2026-09"), "2026-09-01");
    assert.equal(normaliseMonth("2026-09-17"), "2026-09-01");
    assert.equal(normaliseMonth("2026-13"), null);
    assert.equal(normaliseMonth(""), null);
  });

  it("knows the last day of each month, including leap February", () => {
    assert.deepEqual(monthBounds("2026-09"), { start: "2026-09-01", end: "2026-09-30" });
    assert.equal(monthBounds("2028-02").end, "2028-02-29");
    assert.equal(monthBounds("2026-02").end, "2026-02-28");
  });

  it("puts the deadline on the 7th of the next month, rolling over the year", () => {
    assert.equal(deadlineFor("2026-09-01"), "2026-10-07");
    assert.equal(deadlineFor("2026-12"), "2027-01-07");
  });
});

describe("phaseFor", () => {
  it("is open during the month and cannot be submitted", () => {
    const p = phaseFor(batch(), kl("2026-09-30T23:59:00"));
    assert.equal(p.phase, "open");
    assert.equal(p.canEdit, true);
    assert.equal(p.canSubmit, false);
  });

  it("becomes ready on the 1st of next month (Malaysia time)", () => {
    // 2026-09-30 16:30 UTC is already 1 October in Kuala Lumpur.
    const p = phaseFor(batch(), new Date("2026-09-30T16:30:00Z"));
    assert.equal(p.phase, "ready");
    assert.equal(p.canSubmit, true);
    assert.equal(p.overdue, false);
    assert.equal(p.daysLeft, 6);
  });

  it("is overdue after the 7th until submitted", () => {
    assert.equal(phaseFor(batch(), kl("2026-10-08T09:00:00")).overdue, true);
    assert.equal(phaseFor(batch(), kl("2026-10-07T23:00:00")).overdue, false);
    assert.equal(phaseFor(batch({ status: "submitted" }), kl("2026-10-20T09:00:00")).overdue, false);
  });

  it("is read-only once submitted or validated, and editable when rejected", () => {
    for (const status of ["submitted", "validated", "cancelled"]) {
      const p = phaseFor(batch({ status }), kl("2026-10-03T09:00:00"));
      assert.equal(p.phase, status);
      assert.equal(p.canEdit, false);
      assert.equal(p.canSubmit, false);
    }
    const r = phaseFor(batch({ status: "rejected" }), kl("2026-10-03T09:00:00"));
    assert.equal(r.canEdit, true);
    assert.equal(r.canSubmit, true);
  });
});

describe("excludedActivityFor", () => {
  it("blocks Table 3.6 activities by MSIC code", () => {
    assert.equal(excludedActivityFor("45101").key, "automotive");
    assert.equal(excludedActivityFor("51102").key, "aviation");
    assert.equal(excludedActivityFor("41001").key, "construction");
    assert.equal(excludedActivityFor("43211").key, "construction");
    assert.equal(excludedActivityFor("92000").key, "gaming");
    assert.equal(excludedActivityFor("35102").key, "electricity");
    assert.equal(excludedActivityFor("61201").key, "telecom");
  });

  it("allows retail, food, and (until further notice) jewellery", () => {
    assert.equal(excludedActivityFor("47111"), null); // grocery retail
    assert.equal(excludedActivityFor("56101"), null); // restaurants
    assert.equal(excludedActivityFor("47733"), null); // jewellery retail
    assert.equal(excludedActivityFor(""), null);
    assert.equal(excludedActivityFor(null), null);
  });
});

describe("parseRef", () => {
  it("splits prefix and trailing number", () => {
    assert.deepEqual(parseRef("R-000123"), { prefix: "R-", num: 123, width: 6, raw: "R-000123" });
    assert.equal(parseRef("12").prefix, "");
    assert.equal(parseRef("ABC"), null);
  });
});

describe("validateEntries", () => {
  it("passes a clean row", () => {
    const e = entry();
    assert.deepEqual(validateEntries([e], batch()).get(e.id), []);
  });

  it("flags a date outside the month", () => {
    const e = entry({ entry_date: "2026-10-01" });
    assert.deepEqual(codes(validateEntries([e], batch()).get(e.id)), ["date_outside_month"]);
  });

  it("flags tax that is not amount × rate, within one cent", () => {
    const ok = entry({ amount_excl: 33.33, tax_rate: 6, tax_amount: 2.0 });
    const bad = entry({ ref_from: "R0100", amount_excl: 100, tax_rate: 6, tax_amount: 5 });
    const res = validateEntries([ok, bad], batch());
    assert.deepEqual(res.get(ok.id), []);
    assert.deepEqual(codes(res.get(bad.id)), ["tax_mismatch"]);
    assert.equal(res.get(bad.id)[0].severity, "warning");
  });

  it("rejects tax on a not-applicable or exempt row", () => {
    const e = entry({ tax_type: "06", tax_rate: 0, tax_amount: 3 });
    assert.deepEqual(codes(validateEntries([e], batch()).get(e.id)), ["tax_not_applicable"]);
  });

  it("flags a single receipt above RM10,000 but not exactly RM10,000", () => {
    const at = entry({ ref_from: "R0001", amount_excl: 10000, tax_type: "06", tax_rate: 0, tax_amount: 0 });
    const over = entry({ ref_from: "R0002", amount_excl: 9500, tax_rate: 6, tax_amount: 570 });
    const res = validateEntries([at, over], batch());
    assert.deepEqual(res.get(at.id), []);
    assert.deepEqual(codes(res.get(over.id)), ["over_limit"]);
  });

  it("does not apply the RM10,000 rule to a receipt range", () => {
    const e = entry({ ref_from: "R0001", ref_to: "R0300", amount_excl: 25000, tax_amount: 2500 });
    assert.deepEqual(validateEntries([e], batch()).get(e.id), []);
  });

  it("finds duplicate numbers and overlapping ranges", () => {
    const a = entry({ ref_from: "R0001", ref_to: "R0010" });
    const b = entry({ ref_from: "R0010", ref_to: "R0020" });
    const c = entry({ ref_from: "R0021" });
    const d = entry({ ref_from: "CASH", entry_date: "2026-09-02" });
    const e = entry({ ref_from: "cash", entry_date: "2026-09-03" });
    const res = validateEntries([a, b, c, d, e], batch());
    assert.ok(codes(res.get(a.id)).includes("duplicate_ref"));
    assert.ok(codes(res.get(b.id)).includes("duplicate_ref"));
    assert.deepEqual(res.get(c.id), []);
    assert.ok(codes(res.get(d.id)).includes("duplicate_ref"));
    assert.ok(codes(res.get(e.id)).includes("duplicate_ref"));
  });

  it("ignores rows that were moved out", () => {
    const a = entry({ ref_from: "R0001" });
    const b = entry({ ref_from: "R0001", status: "moved_out" });
    const res = validateEntries([a, b], batch());
    assert.deepEqual(res.get(a.id), []);
    assert.equal(res.has(b.id), false);
  });

  it("needs a description on payments to individuals", () => {
    const e = entry({ ref_from: "PV001", tax_type: "06", tax_rate: 0, tax_amount: 0 });
    const res = validateEntries([e], batch({ type: "individual_payments" }));
    assert.deepEqual(codes(res.get(e.id)), ["missing_description"]);
  });

  it("rejects empty references, amounts and a backwards range", () => {
    const e = entry({ ref_from: "", amount_excl: 0, tax_amount: 0 });
    const f = entry({ ref_from: "R0050", ref_to: "R0040" });
    const res = validateEntries([e, f], batch());
    assert.deepEqual(codes(res.get(e.id)), ["invalid_amount", "missing_ref"]);
    assert.ok(codes(res.get(f.id)).includes("invalid_range"));
  });

  it("rolls issues up to a row status", () => {
    assert.equal(statusFromIssues([]), "ok");
    assert.equal(statusFromIssues([{ severity: "warning" }]), "warning");
    assert.equal(statusFromIssues([{ severity: "warning" }, { severity: "error" }]), "error");
  });
});

describe("summarise", () => {
  it("counts receipts inside ranges and excludes moved-out rows", () => {
    const s = summarise([
      entry({ ref_from: "R0001", ref_to: "R0010", amount_excl: 500, tax_amount: 50 }),
      entry({ ref_from: "R0011", amount_excl: 20.1, tax_amount: 2.01 }),
      entry({ ref_from: "R0012", amount_excl: 999, tax_amount: 99.9, status: "moved_out" }),
    ]);
    assert.deepEqual(s, {
      rows: 2, receipts: 11, totalExcl: 520.1, totalTax: 52.01, totalIncl: 572.11, movedOut: 1,
    });
  });
});

describe("groupEntries", () => {
  const rows = () => [
    entry({ ref_from: "R0003", amount_excl: 30, tax_amount: 3 }),
    entry({ ref_from: "R0001", ref_to: "R0002", amount_excl: 20, tax_amount: 2 }),
    entry({ ref_from: "R0004", amount_excl: 40, tax_amount: 4, branch: "Branch B" }),
    entry({ ref_from: "R0006", amount_excl: 60, tax_amount: 6 }), // gap at R0005
    entry({ ref_from: "R0007", amount_excl: 70, tax_type: "06", tax_rate: 0, tax_amount: 0 }),
  ];

  it("merges a continuous chain and breaks on a gap or a tax change", () => {
    const lines = groupEntries(rows(), "range");
    assert.deepEqual(
      lines.map((l) => [l.refFrom, l.refTo, l.amountExcl, l.taxAmount]),
      [
        ["R0001", "R0004", 90, 9],
        ["R0006", "R0006", 60, 6],
        ["R0007", "R0007", 70, 0],
      ],
    );
  });

  it("keeps one line per row for 'receipt'", () => {
    assert.equal(groupEntries(rows(), "receipt").length, 5);
  });

  it("builds ranges separately per branch", () => {
    const lines = groupEntries(rows(), "branch");
    const b = lines.filter((l) => l.branch === "Branch B");
    assert.deepEqual(b.map((l) => l.refFrom), ["R0004"]);
    assert.ok(lines.some((l) => l.refFrom === "R0001" && l.refTo === "R0003"));
  });

  it("skips moved-out rows", () => {
    const lines = groupEntries([entry({ ref_from: "R1" }), entry({ ref_from: "R2", status: "moved_out" })]);
    assert.equal(lines.length, 1);
    assert.equal(lines[0].refTo, "R1");
  });
});

describe("lineDescription", () => {
  it("leads with the reference numbers", () => {
    assert.equal(lineDescription({ refFrom: "R1", refTo: "R9", descriptions: [], branch: null }, "public_sales"), "Receipts R1 - R9");
    assert.equal(
      lineDescription({ refFrom: "PV1", refTo: "PV1", descriptions: ["Used books", "Used books"], branch: "KL" }, "individual_payments"),
      "Payment voucher PV1 (KL): Used books",
    );
  });

  it("stays within LHDN's 300 characters", () => {
    const d = lineDescription({ refFrom: "R1", refTo: "R2", descriptions: ["x".repeat(400)], branch: null }, "public_sales");
    assert.equal(d.length, 300);
  });
});

describe("buildInvoicePayload", () => {
  it("produces a consolidated 01 for public sales with code 004 on every line", () => {
    const p = buildInvoicePayload({
      batch: batch(),
      entries: [entry({ ref_from: "R1" }), entry({ ref_from: "R2", amount_excl: 50, tax_amount: 5 })],
      generalPublicClientId: 99,
      invoiceNumber: "CON-202609-01",
      issueDate: "2026-10-02",
    });
    assert.equal(p.typeCode, "01");
    assert.equal(p.isConsolidated, true);
    assert.equal(p.clientId, 99);
    assert.equal(p.billingPeriodStart, "2026-09-01");
    assert.equal(p.billingPeriodEnd, "2026-09-30");
    assert.equal(p.items.length, 1);
    assert.ok(p.items.every((i) => i.classifCode === "004"));
    assert.equal(p.items[0].unitPrice, 150);
    assert.equal(p.items[0].taxAmount, 15);
    assert.equal(p.totalIncludingTax, 165);
    assert.equal(p.selfBilledReason, null);
  });

  it("produces a consolidated self-billed 11 for payments to individuals", () => {
    const p = buildInvoicePayload({
      batch: batch({ type: "individual_payments", sb_reason: "individual_not_in_business" }),
      entries: [entry({ ref_from: "PV1", description: "Recycled paper", tax_type: "06", tax_rate: 0, tax_amount: 0 })],
      generalPublicClientId: 99,
      invoiceNumber: "SBC-202609-01",
      issueDate: "2026-10-02",
    });
    assert.equal(p.typeCode, "11");
    assert.equal(p.selfBilledReason, "individual_not_in_business");
    assert.equal(p.items[0].itemName, "Payment voucher PV1: Recycled paper");
  });
});

describe("tax type codes", () => {
  it("flags a code LHDN does not know", () => {
    const e = entry({ tax_type: "SST", tax_rate: 0, tax_amount: 0 });
    assert.deepEqual(codes(validateEntries([e], batch()).get(e.id)), ["invalid_tax_type"]);
  });
});
