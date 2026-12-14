// backend/integration/api.int.js
// ─────────────────────────────────────────────────────────────────────────────
// API integration tests: the real backend (routes, controllers, models,
// middleware) against a real PostgreSQL TEST database and a stand-in MyInvois.
// Unit tests (npm test) check single functions; these check that the parts
// work together through the HTTP API, as the web app uses them.
//
//   Run:   npm run test:integration          (from the backend folder)
//   Needs: backend/.env.test pointing at an EMPTY database whose name
//          contains "test" (see backend/.env.test.example). Every run
//          deletes all data in it. Your real database is never touched.
//
// The groups run in order and build on each other (one company's invoice is
// later received by the other, ownership is transferred near the end).
// ─────────────────────────────────────────────────────────────────────────────
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { PASSWORD, client, resetDatabase, seedCompany, seedUser, settle, startStack } from "./harness.js";
import { UNKNOWN_TIN } from "./fakeMyInvois.js";

let stack, call, db, q;
const tok = {};
const ids = {};
const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10); // Malaysia date

const invoiceBody = (number, clientId, itemName = "Consulting service") => ({
  typeCode: "01", invoiceNumber: number, issueDate: today, clientId, currency: "MYR", exchangeRate: 1,
  totalExcludingTax: 200, totalTaxAmount: 0, totalIncludingTax: 200, totalPayableAmount: 200,
  payment: { paymentModeCode: "03" },
  items: [{ itemName, quantity: 2, unitPrice: 100, classifCode: "022", uom: "C62", taxType: "06", taxPercent: 0, taxAmount: 0 }],
});
const clientBody = (name, tin, brn) => ({
  category: "company", name, tin, registrationType: "BRN", registrationNo: brn, phone: "+60387654321",
  email: `${brn}@example.com`, addLine1: "9 Jalan Pelanggan", city: "Shah Alam", state: "10", postcode: "40000", country: "MYS", msicCode: "46900",
});
const idOf = (r) => r.data?.id ?? r.data?.invoice?.id ?? r.data?.client?.id;
const notified = async (type, invoiceId) =>
  (await q(`SELECT user_id FROM notifications WHERE type = $1 AND invoice_id = $2 ORDER BY user_id`, [type, invoiceId])).map((x) => x.user_id);
const sorted = (a) => [...a].sort((x, y) => x - y);
const login = async (email) => (await call("POST", "/auth/login", null, { email, password: PASSWORD })).data?.token;

before(async () => {
  stack = await startStack();
  call = client(stack.api);
  db = stack.db;
  q = async (sql, p) => (await db.query(sql, p)).rows;
  await resetDatabase(db);

  ids.A = await seedCompany(db, { name: "Alpha Sdn Bhd", tin: "C11111111110", brn: "202001000001" });
  ids.B = await seedCompany(db, { name: "Beta Sdn Bhd", tin: "C22222222220", brn: "202001000002" });
  ids.C = await seedCompany(db, { name: "Gamma Sdn Bhd", tin: "C55555555550", brn: "202001000005" });
  ids.ownerA = await seedUser(db, { name: "Owner A", email: "owner.a@example.com", role: "super_admin", companyId: ids.A });
  ids.adminA = await seedUser(db, { name: "Admin A", email: "admin.a@example.com", role: "admin", companyId: ids.A });
  ids.staffA = await seedUser(db, { name: "Staff A", email: "staff.a@example.com", role: "staff", companyId: ids.A, perms: [true, true, false, false, false, false] });
  ids.mgrA = await seedUser(db, { name: "Manager A", email: "mgr.a@example.com", role: "staff", companyId: ids.A, perms: [true, true, true, true, true, false] });
  ids.ownerB = await seedUser(db, { name: "Owner B", email: "owner.b@example.com", role: "super_admin", companyId: ids.B });
  ids.staffB = await seedUser(db, { name: "Staff B", email: "staff.b@example.com", role: "staff", companyId: ids.B, perms: [true, true, false, false, false, false] });
  ids.ownerC = await seedUser(db, { name: "Owner C", email: "owner.c@example.com", role: "super_admin", companyId: ids.C });
  // Company A submits to LHDN by hand in these tests (the default, "Auto-validate
  // upon approval", sends at approval; group 17 tests that path).
  await db.query(
    `UPDATE companies SET invoice_settings = COALESCE(invoice_settings, '{}'::jsonb) || '{"autoValidateLhdn": false}'::jsonb WHERE id = $1`,
    [ids.A],
  );
});

after(async () => { if (stack) await stack.stop(); });

describe("1. Login and authentication", () => {
  it("every seeded user can log in", async () => {
    for (const [k, email] of Object.entries({ ownerA: "owner.a", adminA: "admin.a", staffA: "staff.a", mgrA: "mgr.a", ownerB: "owner.b", staffB: "staff.b", ownerC: "owner.c" })) {
      tok[k] = await login(`${email}@example.com`);
      assert.ok(tok[k], `login ${k}`);
    }
  });
  it("a wrong password is refused", async () => {
    assert.equal((await call("POST", "/auth/login", null, { email: "owner.a@example.com", password: "nope" })).status, 401);
  });
  it("a request without a token is refused", async () => {
    assert.equal((await call("GET", "/invoices", null)).status, 401);
  });
});

describe("2. Everyday pages load", () => {
  const pages = {
    ownerA: ["/invoices", "/invoices/dashboard", "/invoices/search?q=a", "/invoices/next-number", "/invoices/signing-status", "/clients", "/clients/removed",
      "/notifications", "/notifications/unread-count", "/consolidations", "/consolidations/rules", "/received-documents", "/company", "/admin/users", "/invoices?createdByMe=true"],
    staffA: ["/invoices", "/invoices/dashboard", "/clients", "/notifications", "/consolidations", "/received-documents", "/company", "/invoices?createdByMe=true"],
  };
  for (const [who, paths] of Object.entries(pages)) {
    for (const p of paths) {
      it(`${who} GET ${p}`, async () => {
        const r = await call("GET", p, tok[who]);
        assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
      });
    }
  }
  it("staff cannot open the user list", async () => {
    assert.equal((await call("GET", "/admin/users", tok.staffA)).status, 403);
  });
});

describe("3. Each company's own LHDN credentials", () => {
  const credsA = { environment: "sandbox", clientId: "client-A", clientSecret1: "secret-A" };
  it("owner sees 'none yet' and may edit; admin sees it read-only; staff cannot see it", async () => {
    let r = await call("GET", "/invoices/lhdn-connection", tok.ownerA);
    assert.equal(r.data.source, "none"); assert.equal(r.data.canEdit, true);
    r = await call("GET", "/invoices/lhdn-connection", tok.adminA);
    assert.equal(r.status, 200); assert.equal(r.data.canEdit, false);
    assert.equal((await call("GET", "/invoices/lhdn-connection", tok.staffA)).status, 403);
  });
  it("only the owner can save credentials", async () => {
    assert.equal((await call("PUT", "/invoices/lhdn-credentials", tok.adminA, credsA)).status, 403);
    assert.equal((await call("PUT", "/invoices/lhdn-credentials", tok.mgrA, credsA)).status, 403);
  });
  it("a secret MyInvois refuses is not saved", async () => {
    const r = await call("PUT", "/invoices/lhdn-credentials", tok.ownerA, { ...credsA, clientSecret1: "wrong" });
    assert.equal(r.status, 422);
    assert.equal((await q(`SELECT 1 FROM company_lhdn_credentials`)).length, 0);
  });
  it("each owner saves their company's credentials (B through its spare secret)", async () => {
    let r = await call("PUT", "/invoices/lhdn-credentials", tok.ownerA, credsA);
    assert.equal(r.status, 200); assert.equal(r.data.verified, true);
    r = await call("PUT", "/invoices/lhdn-credentials", tok.ownerB, { environment: "sandbox", clientId: "client-B", clientSecret1: "bad", clientSecret2: "secret-B" });
    assert.equal(r.status, 200);
  });
  it("the result is kept in the database: 'Connected' on the next visit without testing again", async () => {
    const [row] = await q(`SELECT last_check_ok, last_check_at FROM company_lhdn_credentials WHERE company_id = $1`, [ids.A]);
    assert.equal(row.last_check_ok, true); assert.ok(row.last_check_at);
    const tokensBefore = stack.lhdn.calls().filter((c) => c.path === "/connect/token").length;
    const r = await call("GET", "/invoices/lhdn-connection", tok.ownerA);
    assert.deepEqual([r.data.tested, r.data.ok], [true, true]); assert.ok(r.data.checkedAt);
    assert.equal(stack.lhdn.calls().filter((c) => c.path === "/connect/token").length, tokensBefore);
  });
  it("secrets are stored encrypted and never returned", async () => {
    const rows = await q(`SELECT * FROM company_lhdn_credentials ORDER BY company_id`);
    assert.equal(rows.length, 2);
    assert.ok(!JSON.stringify(rows).includes("secret-A") && !JSON.stringify(rows).includes("secret-B"));
    assert.ok(rows[0].client_secret1_enc.startsWith("v1:"));
    const r = await call("GET", "/invoices/lhdn-connection?test=1", tok.adminA);
    assert.equal(r.data.ok, true); assert.equal(r.data.source, "company");
    assert.ok(!/secret-A|"client-A"/.test(JSON.stringify(r.body)));
  });
});

describe("4. Create, approve, submit, validate", () => {
  it("staff adds a client", async () => {
    const r = await call("POST", "/clients", tok.staffA, clientBody("Customer One Sdn Bhd", "C33333333330", "201901000003"));
    assert.ok([200, 201].includes(r.status), JSON.stringify(r.body).slice(0, 300));
    ids.client1 = idOf(r);
  });
  it("staff creates an invoice; it waits for approval and the approvers are told", async () => {
    const r = await call("POST", "/invoices", tok.staffA, invoiceBody("INV-A-0001", ids.client1));
    assert.ok([200, 201].includes(r.status), JSON.stringify(r.body).slice(0, 300));
    ids.inv1 = idOf(r);
    const [row] = await q(`SELECT status, created_by FROM invoices WHERE id = $1`, [ids.inv1]);
    assert.equal(row.status, "pending"); assert.equal(row.created_by, ids.staffA);
    await settle();
    assert.deepEqual(await notified("invoice_submitted_for_approval", ids.inv1), sorted([ids.ownerA, ids.adminA]));
  });
  it("staff cannot approve; an admin can", async () => {
    assert.equal((await call("PATCH", `/invoices/${ids.inv1}/approve`, tok.staffA)).status, 403);
    assert.equal((await call("PATCH", `/invoices/${ids.inv1}/approve`, tok.adminA)).status, 200);
  });
  it("the pre-submission check passes", async () => {
    const r = await call("GET", `/invoices/${ids.inv1}/validate`, tok.adminA);
    assert.equal(r.data?.valid, true, JSON.stringify(r.data?.errors));
  });
  it("staff cannot submit to LHDN; an admin submits and it is Valid", async () => {
    assert.equal((await call("POST", `/invoices/${ids.inv1}/submit-lhdn`, tok.staffA)).status, 403);
    const r = await call("POST", `/invoices/${ids.inv1}/submit-lhdn`, tok.adminA);
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
    assert.equal(r.data.status, "validated"); assert.ok(r.data.uuid);
    const [row] = await q(`SELECT status, lhdn_status, lhdn_uuid, lhdn_long_id FROM invoices WHERE id = $1`, [ids.inv1]);
    assert.equal(row.lhdn_status, "Valid"); assert.ok(row.lhdn_uuid && row.lhdn_long_id);
  });
  it("Valid is told to the owner, the admins and the author, and no other staff", async () => {
    await settle();
    assert.deepEqual(await notified("lhdn_validated", ids.inv1), sorted([ids.ownerA, ids.adminA, ids.staffA]));
  });
  it("its details, 72-hour window and document preview load", async () => {
    for (const p of [`/invoices/${ids.inv1}`, `/invoices/${ids.inv1}/lhdn-details`, `/invoices/${ids.inv1}/lhdn-window`, `/invoices/${ids.inv1}/preview-ubl`]) {
      assert.equal((await call("GET", p, tok.ownerA)).status, 200, p);
    }
  });
});

describe("5. Company B submits with its own credentials", () => {
  it("B's owner creates (approved at once) and submits; it is Valid", async () => {
    const c = await call("POST", "/clients", tok.ownerB, clientBody("Customer Two Sdn Bhd", "C44444444440", "201901000004"));
    const r = await call("POST", "/invoices", tok.ownerB, invoiceBody("INV-B-0001", idOf(c)));
    ids.invB = idOf(r);
    assert.equal((await q(`SELECT status FROM invoices WHERE id = $1`, [ids.invB]))[0].status, "approved");
    const s = await call("POST", `/invoices/${ids.invB}/submit-lhdn`, tok.ownerB);
    assert.equal(s.data?.status, "validated", JSON.stringify(s.body).slice(0, 300));
  });
  it("each company used its own MyInvois account", () => {
    const subs = stack.lhdn.calls().filter((c) => c.method === "POST" && c.path.startsWith("/api/v1.0/documentsubmissions"));
    assert.deepEqual(subs.map((c) => c.client), ["client-A", "client-B"]);
  });
  it("company A cannot open company B's invoice", async () => {
    assert.equal((await call("GET", `/invoices/${ids.invB}`, tok.ownerA)).status, 404);
  });
});

describe("6. Rejected by LHDN, corrected and resubmitted", () => {
  it("LHDN marks it Invalid; the reasons are returned and stored", async () => {
    const r = await call("POST", "/invoices", tok.staffA, invoiceBody("INV-A-0002", ids.client1, "FORCE-INVALID item"));
    ids.inv2 = idOf(r);
    await call("PATCH", `/invoices/${ids.inv2}/approve`, tok.ownerA);
    const s = await call("POST", `/invoices/${ids.inv2}/submit-lhdn`, tok.ownerA);
    assert.equal(s.status, 422);
    assert.match(JSON.stringify(s.data?.reasons), /Buyer TIN is not valid/);
    const [row] = await q(`SELECT status, lhdn_status, lhdn_validation_errors FROM invoices WHERE id = $1`, [ids.inv2]);
    assert.equal(row.status, "rejected"); assert.equal(row.lhdn_status, "Invalid");
    assert.match(row.lhdn_validation_errors, /Buyer TIN/);
  });
  it("the owner, the admins and the author are told", async () => {
    await settle();
    assert.deepEqual(await notified("lhdn_rejected", ids.inv2), sorted([ids.ownerA, ids.adminA, ids.staffA]));
  });
  it("the author reopens, corrects and resubmits; it is Valid and the old reasons are cleared", async () => {
    assert.equal((await call("PATCH", `/invoices/${ids.inv2}/resubmit`, tok.staffA)).status, 200);
    assert.equal((await call("PUT", `/invoices/${ids.inv2}`, tok.staffA, invoiceBody("INV-A-0002", ids.client1, "Corrected item"))).status, 200);
    if ((await q(`SELECT status FROM invoices WHERE id = $1`, [ids.inv2]))[0].status === "draft") await call("PATCH", `/invoices/${ids.inv2}/submit`, tok.staffA);
    await call("PATCH", `/invoices/${ids.inv2}/approve`, tok.adminA);
    const s = await call("POST", `/invoices/${ids.inv2}/submit-lhdn`, tok.adminA);
    assert.equal(s.data?.status, "validated", JSON.stringify(s.body).slice(0, 300));
    const [row] = await q(`SELECT lhdn_validation_errors, rejection_reason FROM invoices WHERE id = $1`, [ids.inv2]);
    assert.equal(row.lhdn_validation_errors, null); assert.equal(row.rejection_reason, null);
  });
});

describe("7. Approver rejection, drafts, cancellation and credit notes", () => {
  it("an approver rejects with a reason; the author and owner are told, not the approver", async () => {
    const r = await call("POST", "/invoices", tok.staffA, invoiceBody("INV-A-0003", ids.client1));
    ids.inv3 = idOf(r);
    assert.equal((await call("PATCH", `/invoices/${ids.inv3}/reject`, tok.adminA, { reason: "Wrong customer" })).status, 200);
    await settle();
    assert.deepEqual(await notified("invoice_rejected", ids.inv3), sorted([ids.ownerA, ids.staffA]));
  });
  it("a draft is saved, edited, sent for approval and withdrawn", async () => {
    const r = await call("POST", "/invoices", tok.staffA, { ...invoiceBody("INV-A-0009", ids.client1), saveAsDraft: true });
    const id = idOf(r);
    assert.equal((await q(`SELECT status FROM invoices WHERE id = $1`, [id]))[0].status, "draft");
    assert.equal((await call("PUT", `/invoices/${id}`, tok.staffA, { ...invoiceBody("INV-A-0009", ids.client1, "Edited"), saveAsDraft: true })).status, 200);
    assert.equal((await call("PATCH", `/invoices/${id}/submit`, tok.staffA)).status, 200);
    await settle();
    assert.deepEqual(await notified("invoice_submitted_for_approval", id), sorted([ids.ownerA, ids.adminA]));
    assert.equal((await call("PATCH", `/invoices/${id}/cancel`, tok.staffA)).status, 200);
  });
  it("a Valid invoice is cancelled in MyInvois within 72 hours", async () => {
    const r = await call("POST", `/invoices/${ids.inv1}/lhdn-cancel`, tok.adminA, { reason: "Wrong amount" });
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
    const [row] = await q(`SELECT status, lhdn_status FROM invoices WHERE id = $1`, [ids.inv1]);
    assert.equal(row.status, "cancelled"); assert.equal(row.lhdn_status, "Cancelled");
    await settle();
    assert.deepEqual(await notified("lhdn_cancelled", ids.inv1), sorted([ids.ownerA, ids.staffA]));
  });
  it("a credit note against a Valid invoice is Valid", async () => {
    const r = await call("POST", "/invoices", tok.ownerA, { ...invoiceBody("CN-A-0001", ids.client1, "Returned item"), typeCode: "02", originalInvoiceId: ids.inv2 });
    const id = idOf(r);
    assert.ok(id, JSON.stringify(r.body).slice(0, 300));
    // Created by the owner, so another approver signs it off.
    assert.equal((await call("PATCH", `/invoices/${id}/approve`, tok.adminA)).status, 200);
    assert.equal((await call("POST", `/invoices/${id}/submit-lhdn`, tok.ownerA)).data?.status, "validated");
  });
  it("company settings: admin may change them, staff may not", async () => {
    assert.equal((await call("PATCH", "/company/invoice-settings", tok.ownerA, { defaultCurrency: "MYR", digitalSignature: false, autoValidateLhdn: false })).status, 200);
    assert.equal((await call("PATCH", "/company/invoice-settings", tok.staffA, { defaultCurrency: "USD" })).status, 403);
  });
});

describe("8. Received documents and the buyer's rejection", () => {
  it("company A sends an invoice to company B", async () => {
    const c = await call("POST", "/clients", tok.adminA, clientBody("Beta Sdn Bhd", "C22222222220", "202001000002"));
    const r = await call("POST", "/invoices", tok.adminA, invoiceBody("INV-A-TO-B", idOf(c)));
    ids.toB = idOf(r);
    assert.equal((await call("PATCH", `/invoices/${ids.toB}/approve`, tok.ownerA)).status, 200);
    const s = await call("POST", `/invoices/${ids.toB}/submit-lhdn`, tok.adminA);
    assert.equal(s.data?.status, "validated", JSON.stringify(s.body).slice(0, 300));
    ids.toBuuid = s.data.uuid;
  });
  it("B sees it under Received, with A as supplier; A does not", async () => {
    let r = await call("GET", "/received-documents?refresh=true", tok.ownerB);
    assert.equal(r.data.lhdnConfigured, true);
    const doc = r.data.documents.find((d) => d.uuid === ids.toBuuid);
    assert.equal(doc?.supplier_name, "Alpha Sdn Bhd"); assert.equal(doc?.can_reject, true);
    r = await call("GET", "/received-documents?refresh=true", tok.ownerA);
    assert.ok(!r.data.documents.some((d) => d.uuid === ids.toBuuid));
  });
  it("B rejects it with a reason, once", async () => {
    assert.equal((await call("POST", `/received-documents/${ids.toBuuid}/reject`, tok.ownerB, {})).status, 400);
    const r = await call("POST", `/received-documents/${ids.toBuuid}/reject`, tok.ownerB, { reason: "Wrong amount" });
    assert.equal(r.status, 200); assert.ok(r.data.reject_requested_at);
    assert.equal((await call("POST", `/received-documents/${ids.toBuuid}/reject`, tok.ownerB, { reason: "again" })).status, 400);
  });
  it("the background check tells A's owner, admins and author", async () => {
    const { syncSentDocuments } = await import("../src/jobs/lhdnStatusSync.js");
    await syncSentDocuments();
    await settle();
    const [row] = await q(`SELECT lhdn_rejection_requested_at, lhdn_rejection_reason FROM invoices WHERE id = $1`, [ids.toB]);
    assert.ok(row.lhdn_rejection_requested_at); assert.equal(row.lhdn_rejection_reason, "Wrong amount");
    assert.deepEqual(await notified("lhdn_rejection_requested", ids.toB), sorted([ids.ownerA, ids.adminA]));
  });
});

describe("9. Background status checks", () => {
  it("a cancellation made on the MyInvois portal is picked up and told", async () => {
    const [{ lhdn_uuid }] = await q(`SELECT lhdn_uuid FROM invoices WHERE id = $1`, [ids.inv2]);
    stack.lhdn.portalCancel(lhdn_uuid);
    const { runLhdnStatusSync } = await import("../src/jobs/lhdnStatusSync.js");
    await runLhdnStatusSync();
    const [row] = await q(`SELECT status, lhdn_status FROM invoices WHERE id = $1`, [ids.inv2]);
    assert.equal(row.status, "cancelled"); assert.equal(row.lhdn_status, "Cancelled");
    await settle();
    assert.ok((await notified("lhdn_cancelled", ids.inv2)).includes(ids.staffA));
    assert.equal((await q(`SELECT status FROM invoices WHERE id = $1`, [ids.invB]))[0].status, "validated", "company B untouched");
  });
});

describe("10. Who may manage whom", () => {
  it("nobody below the owner can deactivate the owner or an admin, or create an admin", async () => {
    assert.equal((await call("PATCH", `/admin/users/${ids.ownerA}/deactivate`, tok.adminA)).status, 403);
    assert.equal((await call("PATCH", `/admin/users/${ids.adminA}/deactivate`, tok.mgrA)).status, 403);
    assert.equal((await call("PATCH", `/admin/users/${ids.staffA}`, tok.mgrA, { role: "admin" })).status, 403);
  });
  it("another company's users are out of reach", async () => {
    assert.equal((await call("PATCH", `/admin/users/${ids.staffB}/deactivate`, tok.adminA)).status, 404);
  });
  it("an admin deactivates and reactivates staff; access follows at once", async () => {
    assert.equal((await call("PATCH", `/admin/users/${ids.staffA}/deactivate`, tok.adminA)).status, 200);
    assert.equal((await call("GET", "/invoices", tok.staffA)).status, 403);
    assert.equal((await call("PATCH", `/admin/users/${ids.staffA}/activate`, tok.adminA)).status, 200);
    assert.equal((await call("GET", "/invoices", tok.staffA)).status, 200);
  });
  it("a demoted admin loses admin access without logging in again", async () => {
    assert.equal((await call("PATCH", `/admin/users/${ids.adminA}`, tok.ownerA, { role: "staff", can_upload: true, can_view_history: true })).status, 200);
    assert.equal((await call("GET", "/invoices/lhdn-connection", tok.adminA)).status, 403);
    assert.equal((await call("PATCH", `/admin/users/${ids.adminA}`, tok.ownerA, { role: "admin" })).status, 200);
    assert.equal((await call("GET", "/invoices/lhdn-connection", tok.adminA)).status, 200);
  });
});

describe("11. A company with no saved credentials", () => {
  it("cannot reach LHDN, and is told how to fix it", async () => {
    let r = await call("GET", "/invoices/lhdn-connection?test=1", tok.ownerC);
    assert.equal(r.data.source, "none"); assert.equal(r.data.configured, false);
    const c = await call("POST", "/clients", tok.ownerC, clientBody("Customer C", "C66666666660", "201901000006"));
    const inv = await call("POST", "/invoices", tok.ownerC, invoiceBody("INV-C-0001", idOf(c)));
    r = await call("POST", `/invoices/${idOf(inv)}/submit-lhdn`, tok.ownerC);
    assert.ok(r.status >= 400); assert.match(JSON.stringify(r.body), /LHDN Connection|not connected/i);
    assert.equal((await q(`SELECT status FROM invoices WHERE id = $1`, [idOf(inv)]))[0].status, "approved");
    assert.equal((await call("GET", "/received-documents?refresh=true", tok.ownerC)).data.lhdnConfigured, false);
  });
});

describe("12. Transfer ownership", () => {
  it("is refused for an admin, a wrong password, staff and another company", async () => {
    assert.equal((await call("POST", "/admin/transfer-ownership", tok.adminA, { userId: ids.adminA, password: PASSWORD })).status, 403);
    assert.equal((await call("POST", "/admin/transfer-ownership", tok.ownerA, { userId: ids.adminA, password: "nope" })).status, 401);
    assert.equal((await call("POST", "/admin/transfer-ownership", tok.ownerA, { userId: ids.staffA, password: PASSWORD })).status, 400);
    assert.equal((await call("POST", "/admin/transfer-ownership", tok.ownerA, { userId: ids.ownerB, password: PASSWORD })).status, 404);
  });
  it("the owner hands the company to an admin; exactly one owner remains", async () => {
    assert.equal((await call("POST", "/admin/transfer-ownership", tok.ownerA, { userId: ids.adminA, password: PASSWORD })).status, 200);
    const roles = Object.fromEntries((await q(`SELECT id, role FROM users WHERE company_id = $1`, [ids.A])).map((u) => [u.id, u.role]));
    assert.equal(roles[ids.adminA], "super_admin"); assert.equal(roles[ids.ownerA], "admin");
    assert.equal(Object.values(roles).filter((r) => r === "super_admin").length, 1);
    assert.equal((await q(`SELECT 1 FROM ownership_transfers WHERE company_id = $1`, [ids.A])).length, 1);
  });
  it("the new owner controls the credentials; the old owner works on as an admin", async () => {
    const creds = { environment: "sandbox", clientId: "client-A", clientSecret1: "secret-A" };
    assert.equal((await call("PUT", "/invoices/lhdn-credentials", tok.ownerA, creds)).status, 403);
    assert.equal((await call("PUT", "/invoices/lhdn-credentials", tok.adminA, creds)).status, 200);
    assert.equal((await call("GET", "/admin/users", tok.ownerA)).status, 200);
  });
});

describe("13. A company with no active owner is locked", () => {
  it("its users are stopped and cannot log in; other companies carry on; restoring the owner unlocks it", async () => {
    await q(`UPDATE users SET is_active = false WHERE id = $1`, [ids.ownerB]);
    let r = await call("GET", "/invoices", tok.staffB);
    assert.equal(r.status, 403); assert.equal(r.body?.code, "COMPANY_INACTIVE");
    r = await call("POST", "/auth/login", null, { email: "staff.b@example.com", password: PASSWORD });
    assert.equal(r.status, 403);
    assert.equal((await call("GET", "/invoices", tok.staffA)).status, 200);
    await q(`UPDATE users SET is_active = true WHERE id = $1`, [ids.ownerB]);
    assert.equal((await call("GET", "/invoices", tok.staffB)).status, 200);
  });
});

describe("14. A buyer TIN LHDN cannot find", () => {
  it("is checked when the client is saved, and the answer is listed with the client", async () => {
    const r = await call("POST", "/clients", tok.ownerA, clientBody("Unknown Tin Sdn Bhd", UNKNOWN_TIN, "201901000099"));
    assert.equal(r.status, 201);
    ids.badClient = idOf(r);
    await settle(800);
    const listed = (await call("GET", "/clients", tok.ownerA)).data;
    const c = (listed.clients ?? listed).find((x) => x.id === ids.badClient);
    assert.equal(c.tin_validated, false);
    assert.match(c.tin_validation_message, /not found/i);
  });
  it("the pre-submission check stops the invoice, and nothing is sent to LHDN", async () => {
    const r = await call("POST", "/invoices", tok.ownerA, invoiceBody("INV-A-0901", ids.badClient));
    ids.badInv = idOf(r);
    const v = await call("GET", `/invoices/${ids.badInv}/validate`, tok.ownerA);
    assert.equal(v.data.valid, false);
    const e = v.data.errors.find((x) => x.field === "client_tin");
    assert.ok(e, JSON.stringify(v.data.errors));
    assert.match(e.message, /refused by LHDN/); assert.match(e.message, /Search TIN/);
    const before = stack.lhdn.calls().filter((c) => c.method === "POST" && c.path.startsWith("/api/v1.0/documentsubmissions")).length;
    const s = await call("POST", `/invoices/${ids.badInv}/submit-lhdn`, tok.ownerA);
    assert.ok(s.status >= 400, `expected a refusal, got ${s.status}`);
    assert.equal(stack.lhdn.calls().filter((c) => c.method === "POST" && c.path.startsWith("/api/v1.0/documentsubmissions")).length, before);
  });
  it("correcting the TIN clears the old answer and checks again; the invoice can then go", async () => {
    const r = await call("PUT", `/clients/${ids.badClient}`, tok.ownerA, clientBody("Unknown Tin Sdn Bhd", "C44444444440", "201901000099"));
    assert.equal(r.status, 200);
    await settle(800);
    const [row] = await q(`SELECT tin_validated, tin_validated_at FROM clients WHERE id = $1`, [ids.badClient]);
    assert.equal(row.tin_validated, true); assert.ok(row.tin_validated_at);
    assert.equal((await call("GET", `/invoices/${ids.badInv}/validate`, tok.ownerA)).data.valid, true);
  });
  it("'Check with LHDN' asks again on demand, for the company's own clients only", async () => {
    let r = await call("POST", `/clients/${ids.badClient}/verify-tin`, tok.staffA);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.data.tin_validated, true);
    await q(`UPDATE clients SET tin = $1 WHERE id = $2`, [UNKNOWN_TIN, ids.badClient]);
    r = await call("POST", `/clients/${ids.badClient}/verify-tin`, tok.ownerA);
    assert.equal(r.data.tin_validated, false);
    assert.equal((await call("POST", `/clients/${ids.badClient}/verify-tin`, tok.ownerB)).status, 404);
  });
});

describe("15. Pending approvals: the numbers on the page", () => {
  const pendingList = async (who = tok.ownerA) => (await call("GET", "/invoices?status=pending&limit=100", who)).data;
  const approvedToday = async () => {
    const n = (await pendingList()).stats.approved_today;
    assert.ok(Number.isInteger(Number(n)) && n !== undefined && n !== null, `approved_today is ${n}`);
    return Number(n);
  };
  it("'Approved today' counts today's approvals, and keeps counting them after they are sent to LHDN", async () => {
    const before = (await approvedToday());
    const r = await call("POST", "/invoices", tok.staffA, invoiceBody("INV-A-1501", ids.client1));
    ids.p1 = idOf(r);
    assert.equal((await call("PATCH", `/invoices/${ids.p1}/approve`, tok.adminA)).status, 200);
    assert.equal((await approvedToday()), before + 1);
    assert.equal((await call("POST", `/invoices/${ids.p1}/submit-lhdn`, tok.adminA)).data?.status, "validated");
    assert.equal((await approvedToday()), before + 1, "still approved today after it went to LHDN");
  });
  it("an approval made yesterday is not 'today'", async () => {
    const before = (await approvedToday());
    await q(`UPDATE invoices SET approved_at = approved_at - INTERVAL '1 day' WHERE id = $1`, [ids.p1]);
    assert.equal((await approvedToday()), before - 1);
  });
  it("an owner's own invoice, approved at creation, is not an approval of someone's request", async () => {
    const before = (await approvedToday());
    await call("POST", "/invoices", tok.ownerA, invoiceBody("INV-A-1502", ids.client1));
    assert.equal((await approvedToday()), before);
  });
  it("'waiting since' is when it was sent for approval, not when the draft was first saved", async () => {
    const r = await call("POST", "/invoices", tok.staffA, { ...invoiceBody("INV-A-1503", ids.client1), saveAsDraft: true });
    ids.p3 = idOf(r);
    await q(`UPDATE invoices SET created_at = NOW() - INTERVAL '3 days' WHERE id = $1`, [ids.p3]);
    assert.equal((await call("PATCH", `/invoices/${ids.p3}/submit`, tok.staffA)).status, 200);
    const row = (await pendingList()).invoices.find((i) => i.id === ids.p3);
    assert.ok(row?.pending_since, "pending_since is listed");
    assert.ok(Date.now() - new Date(row.pending_since).getTime() < 60_000, `pending_since ${row.pending_since}`);
  });
  it("a foreign-currency document is listed with its rate, so priority can use the ringgit value", async () => {
    const r = await call("POST", "/invoices", tok.staffA, { ...invoiceBody("INV-A-1504", ids.client1), currency: "USD", exchangeRate: 4.5 });
    ids.p4 = idOf(r);
    const row = (await pendingList()).invoices.find((i) => i.id === ids.p4);
    assert.ok(row, JSON.stringify(r.body).slice(0, 300));
    assert.equal(row.currency_code, "USD");
    assert.equal(Number(row.currency_exchange_rate), 4.5);
  });
  it("the page count, the sidebar badge and the list agree", async () => {
    const list = await pendingList();
    const badge = (await call("GET", "/invoices?status=pending&limit=1", tok.ownerA)).data.total;
    const [{ n }] = await q(`SELECT COUNT(*)::int AS n FROM invoices WHERE company_id = $1 AND status = 'pending'`, [ids.A]);
    assert.deepEqual([list.invoices.length, list.total, Number(list.stats.pending_approval), badge], [n, n, n, n]);
  });
});

describe("16. The LLM switch on the upload page", () => {
  const upload = (token, qs) => fetch(`${stack.api}/invoices/extract-receipt${qs}`, {
    method: "POST",
    headers: { "content-type": "image/png", "x-file-name": "r.png", authorization: `Bearer ${token}` },
    body: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]),
  });
  it("anyone who may upload sees the options; with the AI service down only Off can be picked", async () => {
    const r = await call("GET", "/ai/llm-options", tok.staffA);
    assert.equal(r.status, 200);
    assert.equal(r.data.default, "off");
    const by = Object.fromEntries(r.data.options.map((o) => [o.id, o]));
    assert.deepEqual([by.off.available, by.ollama.available, by.gemini.available], [true, false, false]);
    assert.match(by.gemini.reason, /not reachable/);
    assert.equal((await call("GET", "/ai/llm-options", null)).status, 401);
  });
  it("an unknown choice is refused before anything is read", async () => {
    const r = await upload(tok.staffA, "?llm=chatgpt");
    assert.equal(r.status, 400);
    assert.match((await r.json()).message, /off, ollama, gemini/);
  });
  it("a valid choice is passed on (here the AI service is down, so it says so)", async () => {
    const r = await upload(tok.staffA, "?llm=gemini");
    assert.equal(r.status, 503);
    assert.match((await r.json()).message, /AI service is not available/);
  });
});


describe("17. UAT round 1: amounts, checks and approval rules", () => {
  const row = async (id) => (await q(`SELECT status, created_by, approved_by, total_excluding_tax, total_tax_amount, total_payable_amount FROM invoices WHERE id = $1`, [id]))[0];
  const line = (over = {}) => ({ itemName: "Consulting service", quantity: 2, unitPrice: 100, classifCode: "022", uom: "C62", taxType: "01", taxPercent: 6, ...over });

  it("the author cannot approve their own document while someone else can", async () => {
    const r = await call("POST", "/invoices", tok.adminA, invoiceBody("INV-A-1701", ids.client1));
    const id = idOf(r);
    assert.equal(r.status, 201);
    assert.equal((await row(id)).status, "pending", "an admin's own invoice waits for another approver");
    const own = await call("PATCH", `/invoices/${id}/approve`, tok.adminA);
    assert.equal(own.status, 403);
    assert.match(own.body.message, /another approver must approve it/);
    assert.equal((await call("GET", `/invoices/${id}`, tok.adminA)).data.self_approval_blocked, true);
    assert.equal((await call("PATCH", `/invoices/${id}/approve`, tok.ownerA)).status, 200);
    const after = await row(id);
    assert.deepEqual([after.status, after.approved_by], ["approved", ids.ownerA]);
  });

  it("totals are worked out by the server, not taken from the browser", async () => {
    const r = await call("POST", "/invoices", tok.staffA, {
      ...invoiceBody("INV-A-1702", ids.client1),
      totalExcludingTax: 1, totalTaxAmount: 1, totalIncludingTax: 2, totalPayableAmount: 2,
      items: [line()],
    });
    const saved = await row(idOf(r));
    assert.deepEqual([+saved.total_excluding_tax, +saved.total_tax_amount, +saved.total_payable_amount], [200, 12, 212]);
  });

  it("an exempt line carries no tax even with a rate typed in", async () => {
    const r = await call("POST", "/invoices", tok.staffA, { ...invoiceBody("INV-A-1703", ids.client1), items: [line({ taxType: "E", taxPercent: 6 })] });
    const saved = await row(idOf(r));
    assert.deepEqual([+saved.total_tax_amount, +saved.total_payable_amount], [0, 200]);
  });

  it("a discount larger than its line is refused, but may be kept as a draft", async () => {
    const bad = { ...invoiceBody("INV-A-1704", ids.client1), items: [line({ discount: 500 })] };
    const r = await call("POST", "/invoices", tok.staffA, bad);
    assert.equal(r.status, 400);
    assert.match(r.body.message, /Line 1: discount is more than the line amount/);
    assert.equal((await call("POST", "/invoices", tok.staffA, { ...bad, saveAsDraft: true })).status, 201);
  });

  it("an invoice that fails the checks is saved as a draft and the problems are listed", async () => {
    const r = await call("POST", "/invoices", tok.staffA, { ...invoiceBody("INV-A-1705", ids.client1), exchangeRate: 0, currency: "USD" });
    assert.equal(r.status, 422);
    assert.equal(r.data.savedAsDraft, true);
    assert.ok(r.data.errors.length > 0);
    assert.match(r.body.message, /^Saved as a draft\. \d+ issues? must be fixed/);
    assert.equal((await row(r.data.invoice.id)).status, "draft");
    // Sending the same draft for approval is refused for the same reasons.
    const s = await call("PATCH", `/invoices/${r.data.invoice.id}/submit`, tok.staffA);
    assert.equal(s.status, 422);
    assert.ok(s.data.errors.length > 0);
  });

  it("a zero-amount invoice is allowed, with a warning", async () => {
    const r = await call("POST", "/invoices", tok.staffA, {
      ...invoiceBody("INV-A-1706", ids.client1),
      items: [line({ unitPrice: 0, taxType: "06", taxPercent: 0 })],
    });
    assert.equal(r.status, 201, JSON.stringify(r.body).slice(0, 300));
    assert.ok((r.data.warnings || []).some((w) => /totals 0\.00/.test(w.message)));
  });

  it("credit notes together cannot take back more than the invoice is worth", async () => {
    const inv = await call("POST", "/invoices", tok.staffA, invoiceBody("INV-A-1707", ids.client1));
    const invId = idOf(inv);
    assert.equal((await call("PATCH", `/invoices/${invId}/approve`, tok.adminA)).status, 200);
    assert.equal((await call("POST", `/invoices/${invId}/submit-lhdn`, tok.adminA)).data?.status, "validated");
    assert.equal(Number((await call("GET", `/invoices/${invId}`, tok.staffA)).data.adjustable_amount), 200);

    const note = (n, qty) => ({ ...invoiceBody(n, ids.client1, "Returned item"), typeCode: "02", originalInvoiceId: invId,
      items: [line({ quantity: qty, taxType: "06", taxPercent: 0 })] });
    const first = await call("POST", "/invoices", tok.staffA, note("CN-A-1701", 1.5));   // RM 150
    assert.equal(first.status, 201, JSON.stringify(first.body).slice(0, 300));
    assert.equal(Number((await call("GET", `/invoices/${invId}`, tok.staffA)).data.adjustable_amount), 50);

    const second = await call("POST", "/invoices", tok.staffA, note("CN-A-1702", 1));    // RM 100 > 50 left
    assert.equal(second.status, 400);
    assert.match(second.body.message, /only RM 50\.00 of invoice INV-A-1707 is left/);
    assert.equal((await call("POST", "/invoices", tok.staffA, note("CN-A-1703", 0.5))).status, 201); // exactly what is left
  });

  it("a note against an invoice LHDN has not validated is refused", async () => {
    const inv = await call("POST", "/invoices", tok.staffA, invoiceBody("INV-A-1708", ids.client1));
    const r = await call("POST", "/invoices", tok.staffA, { ...invoiceBody("CN-A-1704", ids.client1), typeCode: "02", originalInvoiceId: idOf(inv) });
    assert.equal(r.status, 400);
    assert.match(r.body.message, /has not been validated by LHDN yet/);
  });

  it("an approver cannot approve a document that fails the checks", async () => {
    const inv = await call("POST", "/invoices", tok.staffA, invoiceBody("INV-A-1709", ids.client1));
    const id = idOf(inv);
    await q(`UPDATE invoices SET currency_code = 'USD', currency_exchange_rate = 0 WHERE id = $1`, [id]);
    const r = await call("PATCH", `/invoices/${id}/approve`, tok.adminA);
    assert.equal(r.status, 422);
    assert.match(r.body.message, /must be fixed before it can be approved/);
    assert.equal((await row(id)).status, "pending");
  });

  it("a shipping postcode is checked against the shipping country", async () => {
    const ship = (postcode) => ({ ...invoiceBody("INV-A-1710", ids.client1),
      shipping: { recipientName: "Lion Pte Ltd", addLine1: "1 Raffles Place", city: "Singapore", postcode, countryCode: "SGP" } });
    const bad = await call("POST", "/invoices", tok.staffA, ship("40000"));
    assert.equal(bad.status, 400);
    assert.match(bad.body.message, /Shipping address: Postcode for Singapore must be 6 digits/);
    assert.equal((await call("POST", "/invoices", tok.staffA, ship("048616"))).status, 201);
  });

  it("a postcode is checked against the client's country", async () => {
    const sg = { ...clientBody("Lion Pte Ltd", "C77777777770", "201901000077"), country: "SGP", state: "17", city: "Singapore" };
    let r = await call("POST", "/clients", tok.staffA, { ...sg, postcode: "40000" });
    assert.equal(r.status, 400);
    assert.match(r.body.message, /Singapore must be 6 digits/);
    r = await call("POST", "/clients", tok.staffA, { ...sg, postcode: "018956" });
    assert.equal(r.status, 201, JSON.stringify(r.body).slice(0, 300));
  });
});
