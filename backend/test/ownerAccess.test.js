// What the company owner (super_admin), an invited admin and staff may do to
// other accounts. The database is replaced by a small fake.
import { afterEach, before, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";

import pool from "../src/config/db.js";
import { requireAuth, requireAdmin, requireOwner } from "../src/middlewares/authMiddleware.js";
import { deactivateUser, activateUser, updateUserRoleAndPermissions, inviteStaff, revokeInvite } from "../src/controllers/adminController.js";

const USERS = {
  1: { id: 1, role: "super_admin", company_id: 1, is_active: true, name: "Owner" },
  2: { id: 2, role: "admin", company_id: 1, is_active: true, name: "Admin" },
  3: { id: 3, role: "staff", company_id: 1, is_active: true, name: "Staff" },
  4: { id: 4, role: "admin", company_id: 1, is_active: true, name: "Admin 2" },
  9: { id: 9, role: "staff", company_id: 2, is_active: true, name: "Other company" },
};
let writes;
const fakeDb = () => {
  writes = [];
  const answer = async (sql, params = []) => {
    const text = String(sql).replace(/\s+/g, " ");
    if (/^\s*(UPDATE|INSERT|DELETE)/i.test(text)) { writes.push(text); return { rows: [{}], rowCount: 1 }; }
    if (/FROM invitations/i.test(text)) return { rows: params[0] == 77 ? [{ id: 77, company_id: 2, role: "staff", status: "pending" }] : [] };
    if (/FROM users/i.test(text)) { const u = USERS[Number(params[0])]; return { rows: u ? [u] : [] }; }
    return { rows: [] };
  };
  mock.method(pool, "query", answer);
  mock.method(pool, "connect", async () => ({ query: answer, release() {} }));
};
const call = async (handler, actor, { params = {}, body = {} } = {}) => {
  const out = { status: 200, message: "" };
  const res = { status(s) { out.status = s; return this; }, json(b) { out.message = b?.message; return this; } };
  await handler({ user: { ...USERS[actor] }, params, body, query: {} }, res, (e) => { if (e) throw e; });
  return out;
};

before(() => { mock.method(console, "log", () => {}); mock.method(console, "warn", () => {}); mock.method(console, "error", () => {}); });
beforeEach(() => { fakeDb(); process.env.JWT_SECRET = "test-secret"; });
afterEach(() => mock.restoreAll());

describe("login check", () => {
  it("takes the role and company from the database, not from an old token", async () => {
    const token = jwt.sign({ id: 3, role: "admin", company_id: 1 }, "test-secret"); // token still says admin
    const req = { headers: { authorization: `Bearer ${token}` } };
    let passed = false;
    await requireAuth(req, { status: () => ({ json() {} }) }, () => { passed = true; });
    assert.equal(passed, true);
    assert.equal(req.user.role, "staff");
    let admin = false; let code = 200;
    await requireAdmin(req, { status: (s) => { code = s; return { json() {} }; } }, () => { admin = true; });
    assert.deepEqual([admin, code], [false, 403]);
  });
});

describe("the owner's account", () => {
  it("cannot be deactivated, demoted or edited by an admin", async () => {
    assert.equal((await call(deactivateUser, 2, { params: { id: "1" } })).status, 403);
    assert.equal((await call(updateUserRoleAndPermissions, 2, { params: { id: "1" }, body: { role: "staff" } })).status, 403);
    assert.equal(writes.length, 0);
  });
});

describe("admins", () => {
  it("can be created, changed or deactivated by the owner only", async () => {
    assert.equal((await call(deactivateUser, 2, { params: { id: "4" } })).status, 403);
    assert.equal((await call(updateUserRoleAndPermissions, 2, { params: { id: "4" }, body: { role: "staff" } })).status, 403);
    assert.equal((await call(updateUserRoleAndPermissions, 2, { params: { id: "3" }, body: { role: "admin" } })).status, 403);
    assert.equal((await call(inviteStaff, 2, { body: { name: "N", email: "n@example.com", role: "admin" } })).status, 403);
    assert.equal(writes.length, 0);
    assert.equal((await call(deactivateUser, 1, { params: { id: "2" } })).status, 200);
    assert.equal(writes.length, 1);
  });
  it("can still manage staff", async () => {
    assert.equal((await call(deactivateUser, 2, { params: { id: "3" } })).status, 200);
    assert.equal((await call(activateUser, 2, { params: { id: "3" } })).status, 200);
  });
});

describe("another company", () => {
  it("users and invitations are out of reach, even for an owner", async () => {
    assert.equal((await call(deactivateUser, 1, { params: { id: "9" } })).status, 404);
    assert.equal((await call(activateUser, 1, { params: { id: "9" } })).status, 404);
    assert.equal((await call(revokeInvite, 1, { params: { id: "77" } })).status, 404);
    assert.equal(writes.length, 0);
  });
});

describe("LHDN credentials", () => {
  it("are for the owner only", async () => {
    const tryAs = async (id) => { let ok = false; await requireOwner({ user: { id } }, { status: () => ({ json() {} }) }, () => { ok = true; }); return ok; };
    assert.deepEqual([await tryAs(1), await tryAs(2), await tryAs(3)], [true, false, false]);
  });
});

// ── Transferring ownership, and a company with no active owner ───────────────
import bcrypt from "bcrypt";
import { transferOwnership } from "../src/controllers/adminController.js";
import { companyHasActiveOwner, transferOwnershipService } from "../src/models/userModel.js";

describe("transfer ownership", () => {
  let people; let log; let hash;
  before(async () => { hash = await bcrypt.hash("Owner#123", 4); });
  beforeEach(() => {
    people = {
      1: { id: 1, role: "super_admin", company_id: 1, is_active: true, is_verified: true, name: "Owner", password: hash },
      2: { id: 2, role: "admin", company_id: 1, is_active: true, is_verified: true, name: "Admin" },
      3: { id: 3, role: "staff", company_id: 1, is_active: true, is_verified: true, name: "Staff" },
      5: { id: 5, role: "admin", company_id: 1, is_active: false, is_verified: true, name: "Inactive admin" },
      9: { id: 9, role: "admin", company_id: 2, is_active: true, is_verified: true, name: "Other company admin" },
    };
    log = [];
    const answer = async (sql, params = []) => {
      const text = String(sql).replace(/\s+/g, " ").trim();
      log.push(text);
      if (/^SELECT password FROM users/.test(text)) return { rows: people[params[0]] ? [{ password: people[params[0]].password }] : [] };
      if (/FOR UPDATE/.test(text)) return { rows: params[1].map((id) => people[id]).filter((p) => p && p.company_id === params[0]) };
      if (/^UPDATE users SET role = 'admin'/.test(text)) { people[params[0]].role = "admin"; return { rows: [], rowCount: 1 }; }
      if (/^UPDATE users SET role = 'super_admin'/.test(text)) { people[params[0]].role = "super_admin"; return { rows: [], rowCount: 1 }; }
      if (/role = 'super_admin' AND is_active = TRUE/.test(text)) return { rows: Object.values(people).some((p) => p.company_id === params[0] && p.role === "super_admin" && p.is_active) ? [{}] : [] };
      if (/FROM users/.test(text)) { const u = people[Number(params[0])]; return { rows: u ? [u] : [] }; }
      return { rows: [], rowCount: 0 };
    };
    mock.method(pool, "query", answer);
    mock.method(pool, "connect", async () => ({ query: answer, release() {} }));
  });
  const go = async (body) => {
    const out = { status: 200, message: "" };
    const res = { status(s) { out.status = s; return this; }, json(b) { out.message = b?.message; return this; } };
    await transferOwnership({ user: { id: 1, role: "super_admin", company_id: 1 }, body }, res, (e) => { if (e) throw e; });
    return out;
  };
  const owners = () => Object.values(people).filter((p) => p.company_id === 1 && p.role === "super_admin").map((p) => p.id);

  it("makes the chosen admin the owner and the old owner an admin, together", async () => {
    const r = await go({ userId: 2, password: "Owner#123" });
    assert.equal(r.status, 200);
    assert.deepEqual(owners(), [2]);
    assert.equal(people[1].role, "admin");
    assert.ok(log.includes("BEGIN") && log.includes("COMMIT"));
    assert.ok(log.some((t) => /INSERT INTO ownership_transfers/.test(t)), "the transfer is recorded");
  });
  it("needs the owner's own password", async () => {
    assert.equal((await go({ userId: 2, password: "wrong" })).status, 401);
    assert.equal((await go({ userId: 2 })).status, 400);
    assert.deepEqual(owners(), [1]);
  });
  it("only goes to an active admin of the same company", async () => {
    assert.equal((await go({ userId: 3, password: "Owner#123" })).status, 400); // staff
    assert.equal((await go({ userId: 5, password: "Owner#123" })).status, 400); // deactivated
    assert.equal((await go({ userId: 9, password: "Owner#123" })).status, 404); // other company
    assert.equal((await go({ userId: 1, password: "Owner#123" })).status, 400); // self
    assert.deepEqual(owners(), [1]);
    assert.equal(log.includes("COMMIT"), false);
  });
  it("cannot be done by someone who is not the owner", async () => {
    assert.deepEqual(await transferOwnershipService(1, 2, 5), { ok: false, reason: "not_owner" });
    assert.deepEqual(owners(), [1]);
  });
  it("a company with no active owner is locked; one with an owner is not", async () => {
    assert.equal(await companyHasActiveOwner(1), true);
    people[1].is_active = false;
    assert.equal(await companyHasActiveOwner(1), false);
    assert.equal(await companyHasActiveOwner(null), true); // still registering, no company yet
  });
});

describe("a locked company", () => {
  it("refuses every request from its users with COMPANY_INACTIVE", async () => {
    mock.method(pool, "query", async () => ({ rows: [{ id: 3, role: "staff", company_id: 1, is_active: true, company_active: false }] }));
    const token = jwt.sign({ id: 3 }, "test-secret");
    let passed = false; let status = 200; let body = null;
    await requireAuth({ headers: { authorization: `Bearer ${token}` } },
      { status: (s) => { status = s; return { json: (b) => { body = b; } }; } }, () => { passed = true; });
    assert.deepEqual([passed, status, body.code], [false, 403, "COMPANY_INACTIVE"]);
  });
});
