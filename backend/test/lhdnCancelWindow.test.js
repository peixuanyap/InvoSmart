// The 72-hour MyInvois window (e-Invoice Guideline v4.8 §2.3.6): a validated
// document can be cancelled in MyInvois only within 72 hours of validation.
// After that it is refused before anything is sent, and the user is told to
// issue a credit, debit or refund note. Documents never sent to LHDN are
// cancelled locally instead (see cancelInvoiceService).
import { describe, it, mock, afterEach } from "node:test";
import assert from "node:assert/strict";
import axios from "axios";

import pool from "../src/config/db.js";
import { lhdnWindow, cancelInLhdn, LHDN_WINDOW_HOURS } from "../src/services/invoiceSubmission.js";

const HOUR = 36e5;
const NOW = new Date("2026-12-02T10:00:00Z");
const validatedAgo = (hours) => ({
  id: 7, company_id: 1, invoice_number: "INV-0007", status: "validated", lhdn_uuid: "UUID7",
  validation_datetime: new Date(NOW.getTime() - hours * HOUR).toISOString(),
});

describe("LHDN 72-hour cancellation window", () => {
  afterEach(() => mock.restoreAll());

  it("is 72 hours", () => {
    assert.equal(LHDN_WINDOW_HOURS, 72);
  });

  it("is open just after validation and shows the hours left", () => {
    const w = lhdnWindow(validatedAgo(1), NOW);
    assert.equal(w.open, true);
    assert.equal(w.hoursLeft, 71);
  });

  it("is still open at 71 hours 50 minutes", () => {
    assert.equal(lhdnWindow(validatedAgo(71 + 50 / 60), NOW).open, true);
  });

  it("is closed at exactly 72 hours and after", () => {
    for (const h of [72, 73, 200]) {
      const w = lhdnWindow(validatedAgo(h), NOW);
      assert.equal(w.open, false, `${h} h`);
      assert.match(w.reason, /credit, debit or refund note/);
    }
  });

  it("has no window for a document LHDN has not validated", () => {
    for (const status of ["draft", "pending", "approved", "submitted", "rejected"]) {
      const w = lhdnWindow({ status, validation_datetime: null }, NOW);
      assert.equal(w.open, false, status);
    }
    assert.match(lhdnWindow({ status: "cancelled" }, NOW).reason, /already been cancelled/);
  });

  it("refuses to cancel after 72 hours without calling MyInvois or the database", async () => {
    const post = mock.method(axios, "put", async () => { throw new Error("must not be called"); });
    const query = mock.method(pool, "query", async () => { throw new Error("must not be called"); });
    const old = validatedAgo(80);
    await assert.rejects(() => cancelInLhdn(old, "Wrong buyer"), (err) => {
      assert.equal(err.statusCode, 400);
      assert.match(err.message, /72 hours/);
      return true;
    });
    assert.equal(post.mock.callCount(), 0);
    assert.equal(query.mock.callCount(), 0);
  });

  it("asks for a reason inside the window", async () => {
    const recent = { ...validatedAgo(2), validation_datetime: new Date(Date.now() - 2 * HOUR).toISOString() };
    await assert.rejects(() => cancelInLhdn(recent, "   "), (err) => {
      assert.equal(err.statusCode, 400);
      assert.match(err.message, /reason is required/);
      return true;
    });
  });
});
