// Search Taxpayer's TIN: the TIN found from an ID number, and LHDN's answers
// for no match, several matches and a bad ID, put in words for the form.
// The database and the MyInvois API are replaced by fakes.
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import axios from "axios";

import pool from "../src/config/db.js";
import { searchTaxpayerTin, runAsCompany, clearTokenCache, clearTinCache } from "../src/services/lhdnService.js";
import { encryptSecret } from "../src/services/lhdnCredentials.js";

const lhdnError = (status, data) => Object.assign(new Error(`HTTP ${status}`), { response: { status, data } });
let calls;

beforeEach(() => {
  mock.method(console, "log", () => {});
  process.env.CREDENTIALS_KEY = "search-tin-test-key";
  clearTokenCache(); clearTinCache();
  calls = [];
  mock.method(pool, "query", async (sql) => /FROM company_lhdn_credentials/.test(String(sql))
    ? { rows: [{ company_id: 1, environment: "sandbox", client_id: "abcd1234efgh", client_secret1_enc: encryptSecret("s1"),
                 client_secret2_enc: null, updated_at: new Date(), updated_by_name: "Owner" }], rowCount: 1 }
    : { rows: [], rowCount: 0 });
  mock.method(axios, "post", async () => ({ data: { access_token: "t", expires_in: 3600 } }));
});
afterEach(() => mock.restoreAll());

const answer = (fn) => mock.method(axios, "get", async (url, opts) => { calls.push({ url, params: opts.params }); return fn(); });
const search = (q) => runAsCompany(1, () => searchTaxpayerTin(q));

describe("searchTaxpayerTin", () => {
  it("returns the TIN LHDN finds for a BRN, and asks LHDN only once for the same BRN", async () => {
    answer(() => ({ data: { tin: "C25480996000" } }));
    const r = await search({ idType: "BRN", idValue: "201801011018" });
    assert.deepEqual([r.found, r.tin], [true, "C25480996000"]);
    assert.match(calls[0].url, /\/api\/v1\.0\/taxpayer\/search\/tin$/);
    assert.deepEqual(calls[0].params, { idType: "BRN", idValue: "201801011018" });
    const again = await search({ idType: "BRN", idValue: "201801011018" });
    assert.equal(again.cached, true);
    assert.equal(calls.length, 1);
  });

  it("says plainly when LHDN has no taxpayer with that ID", async () => {
    answer(() => { throw lhdnError(404, {}); });
    const r = await search({ idType: "NRIC", idValue: "900101011234" });
    assert.equal(r.found, false);
    assert.match(r.message, /no taxpayer with this ID number/);
  });

  it("asks for the ID number when a name matches more than one taxpayer", async () => {
    answer(() => { throw lhdnError(400, { error: { message: "Search criteria in not conclusive, please revise" } }); });
    const r = await search({ name: "Ali Trading" });
    assert.equal(r.found, false);
    assert.match(r.message, /More than one taxpayer matches/);
    assert.deepEqual(calls[0].params, { taxpayerName: "Ali Trading" });
  });

  it("explains an ID LHDN cannot read, and passes on LHDN being unreachable", async () => {
    answer(() => { throw lhdnError(400, { error: "BadArgument" }); });
    assert.match((await search({ idType: "PASSPORT", idValue: "?" })).message, /not in a format LHDN accepts/);
    answer(() => { throw Object.assign(new Error("down"), { code: "ECONNREFUSED" }); });
    await assert.rejects(search({ idType: "BRN", idValue: "202201034567" }), (e) => e.statusCode === 503);
  });
});
