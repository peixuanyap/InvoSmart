// What happens after a document reaches LHDN: who is told, what is stored when
// LHDN says Invalid / Valid, and how the background check follows changes made
// in MyInvois. The database and the MyInvois API are replaced by fakes.
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import axios from "axios";

import pool from "../src/config/db.js";
import { describeValidationResults, signingMode, checkConnection, runAsCompany, clearTokenCache } from "../src/services/lhdnService.js";
import { encryptSecret } from "../src/services/lhdnCredentials.js";
import { lhdnAudience, NOTIFY } from "../src/services/notificationService.js";
import { recordLhdnInvalid, recordLhdnValid } from "../src/services/invoiceSubmission.js";
import { syncPendingVerdicts, syncSentDocuments } from "../src/jobs/lhdnStatusSync.js";

const INVOICE = {
  id: 7, company_id: 1, invoice_number: "INV-0007", created_by: 30, type_code: "01",
  client_name: "Acme", total_payable_amount: 100, lhdn_uuid: "UUID7",
};
const INVALID_DETAILS = {
  status: "Invalid",
  validationResults: {
    status: "Invalid",
    validationSteps: [
      { name: "Step01-ValidateStructure", status: "Valid" },
      { name: "Step03-ValidateTaxpayer", status: "Invalid",
        error: { error: "Buyer TIN is not valid", innerError: [{ error: "TIN C123 does not match the BRN" }] } },
    ],
  },
};

/** Fake database: records every statement, answers by matching its text. */
let queries;
let answers;
const fakeDb = () => {
  queries = [];
  answers = [];
  mock.method(pool, "query", async (sql, params) => {
    const text = String(sql).replace(/\s+/g, " ");
    queries.push({ text, params });
    const hit = answers.find(([re]) => re.test(text));
    const out = hit ? (typeof hit[1] === "function" ? hit[1](params, text) : hit[1]) : [];
    return { rows: out, rowCount: out.length };
  });
};
const admins = [[/FROM users .*role IN \('admin', 'super_admin'\)/, [{ id: 10 }, { id: 11 }]]];
// Company 1 has its own saved MyInvois credentials (there is no shared pair).
const savedCredentials = () => [/FROM company_lhdn_credentials/, () => [{
  company_id: 1, environment: "sandbox", client_id: "abcd1234efgh",
  client_secret1_enc: encryptSecret("s1"), client_secret2_enc: null, updated_at: new Date(), updated_by_name: "Owner",
}]];
const notified = () => queries.filter((q) => /INSERT INTO notifications/.test(q.text))
  .map((q) => ({ type: q.params[2], users: q.params.filter((_, i) => i % 8 === 1 && i < q.params.length - 1) }));
const settle = () => new Promise((r) => setTimeout(r, 20));

beforeEach(() => {
  // Keep the file silent for every test, not only the first: afterEach's
  // restoreAll() puts console back, and the log lines then written in the
  // middle of the runner's messages broke the run on Windows
  // ("Unable to deserialize cloned data").
  mock.method(console, "log", () => {});
  mock.method(console, "warn", () => {});
  mock.method(console, "error", () => {});
  fakeDb();
  clearTokenCache();
  process.env.CREDENTIALS_KEY = "lifecycle-test-key";
  answers.push(savedCredentials());
});
afterEach(() => mock.restoreAll());

describe("who is told about a submitted document", () => {
  it("is every admin plus the author, each once", async () => {
    answers.push(...admins);
    assert.deepEqual((await lhdnAudience(INVOICE)).sort(), [10, 11, 30]);
    assert.deepEqual((await lhdnAudience({ ...INVOICE, created_by: 10 })).sort(), [10, 11]);
  });
});

describe("describeValidationResults", () => {
  it("lists only the failed steps, with the inner reasons", () => {
    const reasons = describeValidationResults(INVALID_DETAILS);
    assert.equal(reasons.length >= 1, true);
    assert.match(reasons.join(" | "), /Buyer TIN is not valid/);
    assert.match(reasons.join(" | "), /does not match the BRN/);
    assert.doesNotMatch(reasons.join(" | "), /ValidateStructure/);
  });
  it("returns nothing for a valid or empty answer", () => {
    assert.deepEqual(describeValidationResults(null), []);
    assert.deepEqual(describeValidationResults({ validationResults: { validationSteps: [{ status: "Valid" }] } }), []);
  });
});

describe("signing switch and connection", () => {
  it("signs automatically unless LHDN_SIGN=off", () => {
    delete process.env.LHDN_SIGN;
    assert.equal(signingMode(), "auto");
    process.env.LHDN_SIGN = "off";
    assert.equal(signingMode(), "off");
    delete process.env.LHDN_SIGN;
  });
  it("reports the connection without revealing the Client ID or secret", async () => {
    const c = await runAsCompany(1, () => checkConnection({ test: false }));
    assert.equal(c.tested, false);
    assert.equal(typeof c.configured, "boolean");
    assert.deepEqual(Object.keys(c).filter((k) => /secret/i.test(k)), ["hasSecondSecret"]);
    assert.equal(c.clientId === null || /^.{0,6}…$/.test(c.clientId), true);
  });
});

describe("LHDN says Invalid", () => {
  it("stores the reasons, marks the document rejected and tells admins and the author", async () => {
    answers.push(...admins);
    mock.method(axios, "post", async () => ({ data: { access_token: "t", expires_in: 3600 } }));
    mock.method(axios, "get", async () => ({ data: INVALID_DETAILS }));
    const { reasons } = await runAsCompany(1, () => recordLhdnInvalid(INVOICE, "UUID7", "fallback"));
    await settle();
    const upd = queries.find((q) => /UPDATE invoices SET/.test(q.text) && /lhdn_validation_errors/.test(q.text));
    assert.ok(upd, "the invoice row is updated");
    assert.match(upd.text, /'rejected'/);
    assert.match(JSON.stringify(upd.params), /Buyer TIN is not valid/);
    assert.match(reasons.join(" "), /Buyer TIN/);
    const n = notified().find((x) => x.type === NOTIFY.LHDN_REJECTED);
    assert.deepEqual([...n.users].sort(), [10, 11, 30]);
  });
  it("still records the rejection when the reasons cannot be fetched", async () => {
    answers.push(...admins);
    mock.method(axios, "post", async () => ({ data: { access_token: "t", expires_in: 3600 } }));
    mock.method(axios, "get", async () => { throw new Error("network"); });
    const { message } = await runAsCompany(1, () => recordLhdnInvalid(INVOICE, "UUID7", "Document rejected"));
    assert.match(message, /Document rejected/);
    assert.ok(queries.some((q) => /UPDATE invoices SET/.test(q.text)));
  });
});

describe("LHDN says Valid", () => {
  it("marks the document validated, clears old reasons and notifies", async () => {
    answers.push(...admins);
    await recordLhdnValid(INVOICE, { uuid: "UUID7", longId: "LONG", validatedAt: "2026-11-16T02:00:00Z" });
    await settle();
    const upd = queries.find((q) => /UPDATE invoices/.test(q.text) && /lhdn_validation_errors = NULL/.test(q.text));
    assert.match(upd.text, /validated/);
    assert.match(upd.text, /lhdn_validation_errors = NULL/);
    assert.deepEqual([...notified().find((x) => x.type === NOTIFY.LHDN_VALIDATED).users].sort(), [10, 11, 30]);
  });
});

describe("background check", () => {
  it("collects a late Valid verdict and notifies", async () => {
    answers.push(...admins, [/FROM invoices WHERE status = 'submitted'/, [INVOICE]]);
    mock.method(axios, "post", async () => ({ data: { access_token: "t", expires_in: 3600 } }));
    mock.method(axios, "get", async () => ({ data: { status: "Valid", longId: "L", dateTimeValidated: "2026-11-16T02:00:00Z" } }));
    assert.equal(await syncPendingVerdicts(), 1);
    await settle();
    assert.ok(notified().some((x) => x.type === NOTIFY.LHDN_VALIDATED));
  });
  it("collects a late Invalid verdict with its reasons", async () => {
    answers.push(...admins, [/FROM invoices WHERE status = 'submitted'/, [INVOICE]]);
    mock.method(axios, "post", async () => ({ data: { access_token: "t", expires_in: 3600 } }));
    mock.method(axios, "get", async () => ({ data: INVALID_DETAILS }));
    assert.equal(await syncPendingVerdicts(), 1);
    await settle();
    assert.ok(notified().some((x) => x.type === NOTIFY.LHDN_REJECTED));
  });
  it("leaves a document alone while LHDN is still validating it", async () => {
    answers.push([/FROM invoices WHERE status = 'submitted'/, [INVOICE]]);
    mock.method(axios, "post", async () => ({ data: { access_token: "t", expires_in: 3600 } }));
    mock.method(axios, "get", async () => ({ data: { status: "Submitted" } }));
    assert.equal(await syncPendingVerdicts(), 0);
    assert.equal(queries.some((q) => /UPDATE invoices/.test(q.text)), false);
  });
  it("follows a cancellation made on the MyInvois portal, and a buyer's rejection request", async () => {
    answers.push(...admins,
      [/UPDATE invoices SET status = 'cancelled'/, (p) => (p[0] === "UUID7" ? [INVOICE] : [])],
      [/UPDATE invoices SET lhdn_rejection_requested_at/, (p) => (p[0] === "UUID8" ? [{ ...INVOICE, id: 8, invoice_number: "INV-0008" }] : [])]);
    mock.method(axios, "post", async () => ({ data: { access_token: "t", expires_in: 3600 } }));
    mock.method(axios, "get", async () => ({ data: {
      result: [
        { uuid: "UUID7", status: "Cancelled", documentStatusReason: "Wrong amount", cancelDateTime: "2026-11-16T03:00:00Z" },
        { uuid: "UUID8", status: "Valid", rejectRequestDateTime: "2026-11-16T03:00:00Z", documentStatusReason: "Not ours", buyerName: "Buyer" },
        { uuid: "UUID9", status: "Valid" },
      ],
      metadata: { totalPages: 1, totalCount: 3 },
    } }));
    assert.equal(await syncSentDocuments(), 2);
    await settle();
    const types = notified().map((x) => x.type);
    assert.ok(types.includes(NOTIFY.LHDN_CANCELLED));
    assert.ok(types.includes(NOTIFY.LHDN_REJECTION_REQUESTED));
  });
});
