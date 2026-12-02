// Invoice Defaults → "Auto-validate upon approval": approving a document also
// sends it to LHDN, when the switch is on and the company is connected.
import { describe, it, mock, afterEach } from "node:test";
import assert from "node:assert/strict";

const { default: pool } = await import("../src/config/db.js");
const { autoSubmitAfterApproval } = await import("../src/controllers/invoiceController.js");

const db = ({ settings, credentials = null }) =>
  mock.method(pool, "query", async (sql) => {
    if (/FROM companies/.test(sql)) return { rows: [{ invoice_settings: settings }] };
    if (/company_lhdn_credentials/.test(sql)) return { rows: credentials ? [credentials] : [] };
    if (/invoices/.test(sql)) throw new Error("must not load or submit the invoice");
    return { rows: [] };
  });

describe("auto-submit after approval", () => {
  afterEach(() => mock.restoreAll());

  it("does nothing when the switch is off", async () => {
    db({ settings: { autoValidateLhdn: false } });
    assert.equal(await autoSubmitAfterApproval(5, 1), null);
  });

  it("approves only, and says why, when the company is not connected to MyInvois", async () => {
    for (const settings of [{ autoValidateLhdn: true }, {}, null]) {   // unset = on, as the setting shows
      db({ settings });
      const r = await autoSubmitAfterApproval(5, 1);
      assert.equal(r.outcome, "not_connected");
      assert.match(r.message, /not connected to MyInvois/);
      mock.restoreAll();
    }
  });
});
