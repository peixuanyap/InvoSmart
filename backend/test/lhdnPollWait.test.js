// Submit to LHDN waits for the verdict while the user watches a pop-up, so the
// wait has a hard limit. The database and the MyInvois API are replaced by fakes.
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import axios from "axios";

import pool from "../src/config/db.js";
import { pollSubmission, runAsCompany, clearTokenCache } from "../src/services/lhdnService.js";
import { encryptSecret } from "../src/services/lhdnCredentials.js";
import { SUBMIT_WAIT } from "../src/services/invoiceSubmission.js";

const savedCredentials = [/FROM company_lhdn_credentials/, () => [{
  company_id: 1, environment: "sandbox", client_id: "abcd1234efgh",
  client_secret1_enc: encryptSecret("s1"), client_secret2_enc: null, updated_at: new Date(), updated_by_name: "Owner",
}]];

beforeEach(() => {
  mock.method(console, "log", () => {});
  mock.method(console, "warn", () => {});
  mock.method(console, "error", () => {});
  process.env.CREDENTIALS_KEY = "poll-wait-test-key";
  clearTokenCache();
  mock.method(pool, "query", async (sql) => {
    const rows = savedCredentials[0].test(String(sql).replace(/\s+/g, " ")) ? savedCredentials[1]() : [];
    return { rows, rowCount: rows.length };
  });
  mock.method(axios, "post", async () => ({ data: { access_token: "t", expires_in: 3600 } }));
});
afterEach(() => mock.restoreAll());

const still = { data: { overallStatus: "InProgress", documentSummary: [{ status: "Submitted", uuid: "U1" }] } };
const poll = (opts) => runAsCompany(1, () => pollSubmission("SUB1", opts));

describe("pollSubmission's time limit", () => {
  it("stops at maxWaitMs and reports the document as pending", async () => {
    const get = mock.method(axios, "get", async () => still);
    const started = Date.now();
    await assert.rejects(
      poll({ maxAttempts: 50, intervalMs: 20, maxIntervalMs: 40, maxWaitMs: 200 }),
      (e) => e.pending === true && e.statusCode === 202,
    );
    const took = Date.now() - started;
    assert.ok(took < 400, `stopped after ${took} ms`);
    assert.ok(get.mock.callCount() >= 2 && get.mock.callCount() < 50, `${get.mock.callCount()} checks`);
  });

  it("cuts a check's own timeout to the time left", async () => {
    const timeouts = [];
    mock.method(axios, "get", async (_url, cfg) => { timeouts.push(cfg.timeout); return still; });
    await assert.rejects(poll({ maxAttempts: 50, intervalMs: 20, maxIntervalMs: 20, maxWaitMs: 3000, requestTimeoutMs: 20_000 }));
    assert.ok(timeouts.every((t) => t <= 3000), `timeouts ${timeouts.join(", ")}`);
  });

  it("still returns the verdict as soon as LHDN gives it", async () => {
    let n = 0;
    mock.method(axios, "get", async () => (++n < 2 ? still
      : { data: { overallStatus: "Valid", documentSummary: [{ status: "Valid", uuid: "U1", longId: "L1" }] } }));
    const r = await poll({ maxAttempts: 10, intervalMs: 10, maxIntervalMs: 20, maxWaitMs: 1000 });
    assert.equal(r.status, "validated");
    assert.equal(r.uuid, "U1");
  });

  it("keeps Submit to LHDN within 25 seconds", () => {
    assert.equal(SUBMIT_WAIT.maxWaitMs, 25_000);
    // The waits alone (2, 3, 4.5, 5, 5, 5 s) never pass the limit by more than one check.
    let delay = SUBMIT_WAIT.intervalMs, waited = 0;
    for (let i = 0; i < SUBMIT_WAIT.maxAttempts; i++) {
      waited += delay;
      delay = Math.min(Math.round(delay * 1.5), SUBMIT_WAIT.maxIntervalMs);
    }
    assert.ok(waited <= 25_000, `${waited} ms of waiting`);
  });
});
