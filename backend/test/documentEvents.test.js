// A document's history (document_events): one row per action, with who and when.
import { describe, it, mock, afterEach } from "node:test";
import assert from "node:assert/strict";
import axios from "axios";

process.env.CREDENTIALS_KEY ||= "test-credentials-key-for-events";

const { default: pool } = await import("../src/config/db.js");
const { EVENTS, recordEvent, describeChanges } = await import("../src/services/documentEvents.js");
const { cancelInLhdn } = await import("../src/services/invoiceSubmission.js");
const { runAsCompany, clearTokenCache } = await import("../src/services/lhdnService.js");
const { encryptSecret } = await import("../src/services/lhdnCredentials.js");

/** Records every INSERT INTO document_events; answers other queries with `rows`. */
const capture = (rows = []) => {
  const events = [];
  mock.method(pool, "query", async (sql, params = []) => {
    if (/INSERT INTO document_events/.test(sql)) {
      const [invoiceId, companyId, event, actorId, actorName, at, note, changes] = params;
      events.push({ invoiceId, companyId, event, actorId, actorName, at, note, changes: changes && JSON.parse(changes) });
      return { rowCount: 1 };
    }
    if (/company_lhdn_credentials/.test(sql)) {
      return { rows: [{ environment: "sandbox", client_id: "c", client_secret1_enc: encryptSecret("s") }] };
    }
    return { rows, rowCount: rows.length };
  });
  return events;
};

describe("recording an event", () => {
  afterEach(() => mock.restoreAll());

  it("saves who did what, when, and why", async () => {
    const events = capture();
    await recordEvent({ invoiceId: 5, companyId: 1, event: EVENTS.REJECTED, actor: { id: 7, name: "Tan" }, note: "Wrong client TIN" });
    assert.deepEqual(events[0], { invoiceId: 5, companyId: 1, event: "rejected", actorId: 7, actorName: "Tan", at: null, note: "Wrong client TIN", changes: null });
  });

  it("keeps LHDN's own time for its verdicts", async () => {
    const events = capture();
    await recordEvent({ invoiceId: 5, companyId: 1, event: EVENTS.LHDN_VALIDATED, at: "2026-12-02T13:39:05Z" });
    assert.equal(events[0].at, "2026-12-02T13:39:05.000Z");
    assert.equal(events[0].actorId, null);                         // LHDN, not a person
  });

  it("never fails the action it records", async () => {
    const err = mock.method(console, "error", () => {});
    mock.method(pool, "query", async () => { throw new Error("relation \"document_events\" does not exist"); });
    assert.equal(await recordEvent({ invoiceId: 5, companyId: 1, event: EVENTS.APPROVED }), false);
    assert.match(err.mock.calls[0].arguments[0], /not saved for invoice 5/);
  });
});

describe("what an edit changed", () => {
  const doc = {
    invoice_number: "INV-1", client_name: "Maju Jaya", issue_date: new Date("2026-12-01T00:00:00Z"), currency_code: "MYR",
    reference_no: null, description: "", tax_option: "exclusive", total_payable_amount: "3440.00",
    lines: [{ description: "Laptop", quantity: "2", unit_price: "1500.00" }, { description: "Install", quantity: "1", unit_price: "200" }],
  };

  it("lists the main fields that changed, from and to", () => {
    const c = describeChanges(doc, { ...doc, client_name: "Ah Seng", total_payable_amount: 3240, issue_date: "2026-12-02" });
    assert.deepEqual(c.fields, {
      Client: { from: "Maju Jaya", to: "Ah Seng" },
      "Issue date": { from: "2026-12-01", to: "2026-12-02" },
      Total: { from: "3440.00", to: "3240.00" },
    });
    assert.equal(c.lines, undefined);
  });

  it("counts added and changed lines", () => {
    const c = describeChanges(doc, { ...doc, lines: [doc.lines[0], { description: "Install", quantity: 2, unit_price: 200 }, { description: "Bag", quantity: 1, unit_price: 50 }] });
    assert.deepEqual(c.lines, { from: 2, to: 3, changed: 2 });
  });

  it("is nothing when only formatting differs (\"\" vs null, 3440 vs \"3440.00\")", () => {
    assert.equal(describeChanges(doc, { ...doc, description: null, total_payable_amount: 3440,
      lines: doc.lines.map((l) => ({ ...l, quantity: Number(l.quantity) })) }), null);
  });
});

describe("LHDN steps are recorded too", () => {
  afterEach(() => mock.restoreAll());

  it("cancelling in MyInvois records who cancelled it and why", async () => {
    const events = capture([{ id: 5, status: "cancelled" }]);
    clearTokenCache();
    mock.method(axios, "post", async () => ({ data: { access_token: "t", expires_in: 3600 } }));
    mock.method(axios, "put", async () => ({ data: {} }));
    const inv = { id: 5, company_id: 1, status: "validated", lhdn_uuid: "U1", invoice_number: "INV-1",
      validation_datetime: new Date(Date.now() - 3600e3).toISOString() };
    await runAsCompany(1, () => cancelInLhdn(inv, "Wrong amount", { id: 7, name: "Tan" }));
    const e = events.find((x) => x.event === "lhdn_cancelled");
    assert.ok(e, "an lhdn_cancelled event");
    assert.equal(e.actorName, "Tan");
    assert.equal(e.note, "Wrong amount");
  });
});
