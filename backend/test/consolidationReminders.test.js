import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { reminderFor } from "../src/jobs/consolidationReminders.js";
import { lhdnWindow } from "../src/services/invoiceSubmission.js";

describe("reminderFor", () => {
  it("stays quiet while the month is running", () => {
    assert.equal(reminderFor("2026-09-01", "2026-09-30"), null);
  });

  it("reminds on the 1st, 5th and 7th of the next month", () => {
    assert.deepEqual(reminderFor("2026-09-01", "2026-10-01"), { kind: "due", deadline: "2026-10-07" });
    assert.equal(reminderFor("2026-09-01", "2026-10-02"), null);
    assert.equal(reminderFor("2026-09-01", "2026-10-05").kind, "due");
    assert.equal(reminderFor("2026-09-01", "2026-10-07").kind, "last_day");
  });

  it("reminds every day once overdue", () => {
    assert.equal(reminderFor("2026-09-01", "2026-10-08").kind, "overdue");
    assert.equal(reminderFor("2026-12-01", "2027-01-20").kind, "overdue");
  });
});

describe("lhdnWindow (72 hours from validation)", () => {
  const validatedAt = "2026-10-01T10:00:00Z";
  const inv = (over = {}) => ({ status: "validated", validation_datetime: validatedAt, ...over });

  it("is open inside 72 hours", () => {
    const w = lhdnWindow(inv(), new Date("2026-10-03T10:00:00Z"));
    assert.equal(w.open, true);
    assert.equal(w.hoursLeft, 24);
    assert.equal(w.closesAt, "2026-10-04T10:00:00.000Z");
  });

  it("closes at 72 hours and points to a credit/debit/refund note", () => {
    const w = lhdnWindow(inv(), new Date("2026-10-04T10:00:01Z"));
    assert.equal(w.open, false);
    assert.match(w.reason, /credit, debit or refund note/);
  });

  it("has no window unless validated", () => {
    assert.equal(lhdnWindow(inv({ status: "submitted" })).open, false);
    assert.match(lhdnWindow(inv({ status: "cancelled" })).reason, /already been cancelled/);
  });
});
