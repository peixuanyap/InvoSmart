// Each company's own MyInvois credentials: encrypted storage, who may change
// them, and that one company's token is never used for another.
import { afterEach, before, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import axios from "axios";

import pool from "../src/config/db.js";
import {
  cleanCredentialInput, decryptSecret, describeCredentials, encryptSecret,
  resolveCredentials, saveCredentials, ENVIRONMENTS,
} from "../src/services/lhdnCredentials.js";
import { checkConnection, clearTokenCache, getAccessToken, getDocumentDetails, runAsCompany } from "../src/services/lhdnService.js";
import { requireOwner } from "../src/middlewares/authMiddleware.js";
import { lhdnAccounts } from "../src/jobs/lhdnStatusSync.js";

let table;       // company_id → row, standing in for company_lhdn_credentials
let roles;       // user id → { role, company_id }
let statements;
const fakeDb = () => {
  table = new Map();
  roles = new Map();
  statements = [];
  mock.method(pool, "query", async (sql, params = []) => {
    const text = String(sql).replace(/\s+/g, " ");
    statements.push({ text, params });
    if (/INSERT INTO company_lhdn_credentials/.test(text)) {
      const [company_id, environment, client_id, s1, s2, updated_by, ok = null, message = null] = params;
      table.set(Number(company_id), { company_id, environment, client_id, client_secret1_enc: s1, client_secret2_enc: s2, updated_by, updated_at: new Date(), updated_by_name: "Owner",
        last_check_ok: ok, last_check_at: ok === null ? null : new Date(), last_check_message: message });
      return { rows: [], rowCount: 1 };
    }
    if (/UPDATE company_lhdn_credentials SET last_check_ok/.test(text)) {
      const r = table.get(Number(params[0]));
      if (r) Object.assign(r, { last_check_ok: params[1], last_check_at: new Date(), last_check_message: params[2] });
      return { rows: [], rowCount: r ? 1 : 0 };
    }
    if (/SELECT company_id FROM company_lhdn_credentials/.test(text)) return { rows: [...table.keys()].map((company_id) => ({ company_id })) };
    if (/FROM company_lhdn_credentials/.test(text)) { const r = table.get(Number(params[0])); return { rows: r ? [r] : [] }; }
    if (/SELECT role, company_id FROM users/.test(text)) { const r = roles.get(Number(params[0])); return { rows: r ? [r] : [] }; }
    return { rows: [], rowCount: 0 };
  });
};

before(() => { mock.method(console, "log", () => {}); mock.method(console, "error", () => {}); });
beforeEach(() => {
  fakeDb();
  clearTokenCache();
  process.env.CREDENTIALS_KEY = "a-long-test-key-for-credentials";
  delete process.env.LHDN_ENVIRONMENT;
  delete process.env.LHDN_BASE_URL; delete process.env.LHDN_CLIENT_ID; delete process.env.LHDN_CLIENT_SECRET1; delete process.env.LHDN_CLIENT_SECRET2;
});
afterEach(() => mock.restoreAll());

const A = { environment: "sandbox", clientId: "client-AAAA-1111", secret1: "secretA1", secret2: "secretA2" };
const B = { environment: "sandbox", clientId: "client-BBBB-2222", secret1: "secretB1", secret2: null };

describe("encryption", () => {
  it("round-trips, and never stores the secret in readable form", () => {
    const enc = encryptSecret("my-client-secret");
    assert.equal(enc.includes("my-client-secret"), false);
    assert.equal(decryptSecret(enc), "my-client-secret");
    assert.notEqual(encryptSecret("my-client-secret"), enc); // fresh IV each time
  });
  it("refuses a tampered value and a changed key", () => {
    const enc = encryptSecret("abc");
    const parts = enc.split(":");
    parts[3] = Buffer.from("zzz").toString("base64");
    assert.throws(() => decryptSecret(parts.join(":")));
    process.env.CREDENTIALS_KEY = "another-key-entirely";
    assert.throws(() => decryptSecret(enc));
  });
});

describe("what the owner types", () => {
  it("is trimmed and checked", () => {
    assert.deepEqual(cleanCredentialInput({ clientId: " id ", clientSecret1: " s1 ", clientSecret2: "" }),
      { environment: "sandbox", clientId: "id", secret1: "s1", secret2: null });
    assert.throws(() => cleanCredentialInput({ environment: "sandbox", clientId: "", clientSecret1: "s" }), /Client ID/);
    assert.throws(() => cleanCredentialInput({ environment: "sandbox", clientId: "id", clientSecret1: "" }), /Secret 1/);
    assert.throws(() => cleanCredentialInput({ environment: "sandbox", clientId: "i d", clientSecret1: "s" }), /spaces/);
  });
});

describe("storage", () => {
  it("saves encrypted, resolves the company's own, and describes without secrets", async () => {
    await saveCredentials(1, 9, A);
    const row = table.get(1);
    assert.equal(JSON.stringify(row).includes("secretA1"), false);
    assert.equal(JSON.stringify(row).includes("secretA2"), false);
    const c = await resolveCredentials(1);
    assert.deepEqual([c.source, c.baseUrl, c.clientId, c.secret1, c.secret2], ["company", ENVIRONMENTS.sandbox, A.clientId, "secretA1", "secretA2"]);
    const d = await describeCredentials(1);
    assert.equal(d.source, "company");
    assert.equal(d.clientId, "client…");
    assert.equal(/secretA|client-AAAA-1111/.test(JSON.stringify(d)), false);
  });
  it("never uses LHDN credentials from .env: a company without its own has none", async () => {
    Object.assign(process.env, { LHDN_BASE_URL: ENVIRONMENTS.sandbox, LHDN_CLIENT_ID: "shared-id", LHDN_CLIENT_SECRET1: "shared-s" });
    assert.equal(await resolveCredentials(5), null);
    assert.equal((await describeCredentials(5)).source, "none");
    await saveCredentials(5, 9, B);
    assert.equal((await resolveCredentials(5)).source, "company");
  });
});

describe("the server decides the environment (LHDN_ENVIRONMENT)", () => {
  it("is sandbox unless set to production; what a company sends is ignored", () => {
    assert.equal(cleanCredentialInput({ environment: "production", clientId: "id", clientSecret1: "s" }).environment, "sandbox");
    process.env.LHDN_ENVIRONMENT = "Production";
    assert.equal(cleanCredentialInput({ environment: "sandbox", clientId: "id", clientSecret1: "s" }).environment, "production");
    process.env.LHDN_ENVIRONMENT = "anything-else";
    assert.equal(cleanCredentialInput({ clientId: "id", clientSecret1: "s" }).environment, "sandbox");
  });
  it("after moving to production, sandbox credentials are not used and the owner is told why", async () => {
    await saveCredentials(1, 9, A);                       // saved while on sandbox
    process.env.LHDN_ENVIRONMENT = "production";
    assert.equal(await resolveCredentials(1), null);
    const d = await describeCredentials(1);
    assert.deepEqual([d.source, d.environment, d.savedForEnvironment], ["none", "production", "sandbox"]);
    await assert.rejects(runAsCompany(1, () => getAccessToken()), (e) => e.code === "LHDN_NOT_CONFIGURED");
  });
});

describe("tokens per company", () => {
  it("asks MyInvois with each company's own ID, secret and environment, and keeps the tokens apart", async () => {
    await saveCredentials(1, 9, A);
    await saveCredentials(2, 9, B);
    const calls = [];
    mock.method(axios, "post", async (url, body) => {
      calls.push({ url, id: body.get("client_id"), secret: body.get("client_secret") });
      return { data: { access_token: `token-for-${body.get("client_id")}`, expires_in: 3600 } };
    });
    assert.equal(await runAsCompany(1, () => getAccessToken()), "token-for-client-AAAA-1111");
    assert.equal(await runAsCompany(2, () => getAccessToken()), "token-for-client-BBBB-2222");
    assert.equal(await runAsCompany(1, () => getAccessToken()), "token-for-client-AAAA-1111");
    assert.equal(calls.length, 2, "the second call for company 1 reuses its token");
    assert.deepEqual(calls[0], { url: `${ENVIRONMENTS.sandbox}/connect/token`, id: A.clientId, secret: "secretA1" });
    assert.deepEqual(calls[1], { url: `${ENVIRONMENTS.sandbox}/connect/token`, id: B.clientId, secret: "secretB1" });
  });
  it("sends API calls to the server's environment with that company's token", async () => {
    process.env.LHDN_ENVIRONMENT = "production";
    await saveCredentials(2, 9, cleanCredentialInput({ clientId: B.clientId, clientSecret1: B.secret1 }));
    mock.method(axios, "post", async () => ({ data: { access_token: "tokB", expires_in: 3600 } }));
    const gets = [];
    mock.method(axios, "get", async (url, cfg) => { gets.push({ url, auth: cfg.headers.Authorization }); return { data: { status: "Valid" } }; });
    await runAsCompany(2, () => getDocumentDetails("U1"));
    assert.deepEqual(gets[0], { url: `${ENVIRONMENTS.production}/api/v1.0/documents/U1/details`, auth: "Bearer tokB" });
  });
  it("uses the spare secret when the first is refused", async () => {
    await saveCredentials(1, 9, A);
    const tried = [];
    mock.method(axios, "post", async (url, body) => {
      tried.push(body.get("client_secret"));
      if (body.get("client_secret") === "secretA1") throw Object.assign(new Error("401"), { response: { status: 401 } });
      return { data: { access_token: "ok", expires_in: 3600 } };
    });
    assert.equal(await runAsCompany(1, () => getAccessToken()), "ok");
    assert.deepEqual(tried, ["secretA1", "secretA2"]);
  });
  it("explains clearly when a company has no credentials at all", async () => {
    await assert.rejects(runAsCompany(3, () => getAccessToken()), (e) => e.code === "LHDN_NOT_CONFIGURED" && e.statusCode === 400);
    const c = await runAsCompany(3, () => checkConnection({ test: true }));
    assert.deepEqual([c.source, c.configured, c.tested], ["none", false, false]);
  });
  it("reports a refused pair on Test connection without leaking it", async () => {
    await saveCredentials(1, 9, A);
    mock.method(axios, "post", async () => { throw Object.assign(new Error("400"), { response: { status: 400 } }); });
    const c = await runAsCompany(1, () => checkConnection({ test: true }));
    assert.deepEqual([c.tested, c.ok], [true, false]);
    assert.match(c.message, /refused/);
    assert.equal(/secretA|client-AAAA-1111/.test(JSON.stringify(c)), false);
  });
});

describe("the last connection check is remembered", () => {
  const accept = () => mock.method(axios, "post", async () => ({ data: { access_token: "ok", expires_in: 3600 } }));
  const refuse = () => mock.method(axios, "post", async () => { throw Object.assign(new Error("401"), { response: { status: 401 } }); });
  const panel = () => runAsCompany(1, () => checkConnection({ test: false }));

  it("never checked: 'not tested', with a hint", async () => {
    await saveCredentials(1, 9, A);
    const c = await panel();
    assert.deepEqual([c.configured, c.tested, c.ok, c.checkedAt], [true, false, null, null]);
    assert.match(c.message, /Test connection/);
  });
  it("credentials checked when saved show 'Connected' straight away", async () => {
    await saveCredentials(1, 9, A, { ok: true, message: "MyInvois accepted the Client ID and Secret." });
    const c = await panel();
    assert.deepEqual([c.tested, c.ok], [true, true]);
    assert.ok(c.checkedAt);
  });
  it("a passed Test connection is still shown after a reload, without asking MyInvois again", async () => {
    await saveCredentials(1, 9, A);
    accept();
    assert.equal((await runAsCompany(1, () => checkConnection({ test: true }))).ok, true);
    const calls = axios.post.mock.calls.length;
    const c = await panel();
    assert.deepEqual([c.tested, c.ok], [true, true]);
    assert.match(c.message, /accepted/);
    assert.equal(axios.post.mock.calls.length, calls);
  });
  it("a refusal is remembered too, and a later success replaces it", async () => {
    await saveCredentials(1, 9, B);
    refuse();
    await runAsCompany(1, () => checkConnection({ test: true }));
    assert.deepEqual([(await panel()).ok, /refused/.test((await panel()).message)], [false, true]);
    axios.post.mock.mockImplementation(async () => ({ data: { access_token: "ok", expires_in: 3600 } }));
    await runAsCompany(1, () => getAccessToken());       // e.g. the next submission
    assert.equal((await panel()).ok, true);
  });
  it("MyInvois being unreachable does not overwrite the last answer", async () => {
    await saveCredentials(1, 9, A, { ok: true, message: "MyInvois accepted the Client ID and Secret." });
    mock.method(axios, "post", async () => { throw Object.assign(new Error("down"), { code: "ECONNREFUSED" }); });
    await assert.rejects(runAsCompany(1, () => getAccessToken()));
    assert.equal((await panel()).ok, true);
  });
  it("replacing the credentials forgets the old answer", async () => {
    await saveCredentials(1, 9, A, { ok: true, message: "ok" });
    await saveCredentials(1, 9, B);
    assert.deepEqual([(await panel()).tested, (await panel()).ok], [false, null]);
  });
});

describe("who may change the credentials", () => {
  const attempt = async (userId) => {
    let status = 200; let passed = false;
    const res = { status: (s) => { status = s; return { json: () => {} }; } };
    await requireOwner({ user: { id: userId } }, res, () => { passed = true; });
    return { status, passed };
  };
  it("is the company owner only: not other admins, not staff", async () => {
    roles.set(1, { role: "super_admin", company_id: 1 });
    roles.set(2, { role: "admin", company_id: 1 });
    roles.set(3, { role: "staff", company_id: 1 });
    assert.deepEqual(await attempt(1), { status: 200, passed: true });
    assert.deepEqual(await attempt(2), { status: 403, passed: false });
    assert.deepEqual(await attempt(3), { status: 403, passed: false });
    assert.deepEqual(await attempt(99), { status: 403, passed: false });
  });
});

describe("background checks", () => {
  it("visit every company with its own credentials, and nothing else", async () => {
    Object.assign(process.env, { LHDN_BASE_URL: ENVIRONMENTS.sandbox, LHDN_CLIENT_ID: "shared-id", LHDN_CLIENT_SECRET1: "shared-s" });
    assert.deepEqual(await lhdnAccounts(), []);
    await saveCredentials(1, 9, A);
    await saveCredentials(2, 9, B);
    assert.deepEqual(await lhdnAccounts(), [1, 2]);
  });
});
