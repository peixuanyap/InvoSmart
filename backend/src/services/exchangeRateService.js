// Live foreign-currency → MYR rates for the invoice form.
//
// Source: Bank Negara Malaysia OpenAPI (free, no key):
//   GET {BNM_API_BASE}/exchange-rate/{CODE}?session=1200&quote=rm
//   Accept: application/vnd.BNM.API.v1+json
// With quote=rm the rate is "RM per `unit` of the foreign currency" (unit is
// 100 for a few currencies such as JPY), so the per-unit rate is middle / unit.
// BNM publishes on Malaysian business days; on weekends and holidays it
// returns the last published rate, whose date we pass on.
//
// The rate is a suggestion: the user can always overwrite it on the invoice.
import axios from "axios";

const BASE = () => process.env.BNM_API_BASE || "https://api.bnm.gov.my/public";
const TTL_MS = 60 * 60 * 1000; // BNM updates a few times a day; an hour is plenty
const cache = new Map(); // code -> { at, value }

/** Turns one BNM exchange-rate payload into { rate, unit, date }. */
export const parseBnmRate = (body, code) => {
  let d = body?.data;
  if (Array.isArray(d)) d = d.find((x) => String(x?.currency_code).toUpperCase() === code);
  const r = d?.rate || {};
  const unit = Number(d?.unit) || 1;
  const raw = [r.middle_rate, r.selling_rate, r.buying_rate].map(Number).find((x) => Number.isFinite(x) && x > 0);
  if (!raw) return null;
  return { rate: Number((raw / unit).toFixed(6)), unit, date: r.date || null };
};

export const getMyrRate = async (currency, { fetch = axios.get, now = Date.now() } = {}) => {
  const code = String(currency || "").toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) {
    throw Object.assign(new Error("Currency must be a 3-letter code"), { statusCode: 400 });
  }
  if (code === "MYR") return { currency: code, rate: 1, unit: 1, date: null, source: "MYR" };
  const hit = cache.get(code);
  if (hit && now - hit.at < TTL_MS) return hit.value;

  let res;
  try {
    res = await fetch(`${BASE()}/exchange-rate/${code}`, {
      params: { session: "1200", quote: "rm" },
      headers: { Accept: "application/vnd.BNM.API.v1+json" },
      timeout: 10_000,
    });
  } catch (e) {
    const status = e.response?.status;
    throw Object.assign(
      new Error(status === 404
        ? `Bank Negara does not publish a rate for ${code}. Enter the rate manually.`
        : "Could not reach Bank Negara for the exchange rate. Enter the rate manually."),
      { statusCode: status === 404 ? 404 : 502 },
    );
  }
  const parsed = parseBnmRate(res.data, code);
  if (!parsed) {
    throw Object.assign(new Error(`No rate for ${code} in Bank Negara's reply. Enter the rate manually.`), { statusCode: 502 });
  }
  const value = { currency: code, ...parsed, source: "Bank Negara Malaysia, 12:00 middle rate" };
  cache.set(code, { at: now, value });
  return value;
};

/** Tests only. */
export const clearRateCache = () => cache.clear();
