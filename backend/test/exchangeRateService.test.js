import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { getMyrRate, parseBnmRate, clearRateCache } from "../src/services/exchangeRateService.js";

beforeEach(() => clearRateCache());

const bnm = (code, unit, middle, date = "2026-11-13") => ({
  data: { currency_code: code, unit, rate: { date, buying_rate: middle - 0.01, selling_rate: middle + 0.01, middle_rate: middle } },
  meta: { quote: "rm", session: "1200" },
});

test("per-unit rate: USD as published, JPY divided by its 100 unit", () => {
  assert.deepEqual(parseBnmRate(bnm("USD", 1, 4.2135), "USD"), { rate: 4.2135, unit: 1, date: "2026-11-13" });
  assert.equal(parseBnmRate(bnm("JPY", 100, 2.789), "JPY").rate, 0.02789);
  assert.equal(parseBnmRate({ data: [bnm("EUR", 1, 4.9).data, bnm("USD", 1, 4.2).data] }, "USD").rate, 4.2);
  assert.equal(parseBnmRate({ data: {} }, "USD"), null);
});

test("MYR needs no lookup; bad codes are refused", async () => {
  assert.equal((await getMyrRate("myr")).rate, 1);
  await assert.rejects(getMyrRate("US"), { statusCode: 400 });
});

test("calls BNM once per hour per currency", async () => {
  let calls = 0;
  const fetch = async (url, opts) => {
    calls++;
    assert.match(url, /\/exchange-rate\/USD$/);
    assert.equal(opts.headers.Accept, "application/vnd.BNM.API.v1+json");
    assert.equal(opts.params.quote, "rm");
    return { data: bnm("USD", 1, 4.2135) };
  };
  const t0 = Date.UTC(2026, 10, 15, 2);
  assert.equal((await getMyrRate("USD", { fetch, now: t0 })).rate, 4.2135);
  await getMyrRate("USD", { fetch, now: t0 + 30 * 60e3 });
  assert.equal(calls, 1);
  await getMyrRate("USD", { fetch, now: t0 + 61 * 60e3 });
  assert.equal(calls, 2);
});

test("BNM unreachable or unknown currency → clear message, not a crash", async () => {
  const down = async () => { throw Object.assign(new Error("ECONNRESET"), {}); };
  await assert.rejects(getMyrRate("USD", { fetch: down }), { statusCode: 502, message: /Enter the rate manually/ });
  const missing = async () => { throw Object.assign(new Error("404"), { response: { status: 404 } }); };
  await assert.rejects(getMyrRate("XYZ", { fetch: missing }), { statusCode: 404 });
});
