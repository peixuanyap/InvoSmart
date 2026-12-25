import axios from "axios";
import { buildUblJson } from "./ublBuilder.js";
import { signDocument } from "./signatureService.js";
import { resolveSigningCredentials } from "./signingCertificates.js";
import crypto from "crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { resolveCredentials, describeCredentials, recordCheck } from "./lhdnCredentials.js";

const ACCEPTED_MESSAGE = "MyInvois accepted the Client ID and Secret.";
import dotenv from "dotenv";
dotenv.config();

const LHDN_DEBUG = process.env.LHDN_DEBUG === "true";

// ── Which company is this call for? ──────────────────────────────────────────
// Every company has its own MyInvois credentials (services/lhdnCredentials.js),
// and there is no shared fallback, so every call to LHDN must know whose it is. Rather than pass a company id
// through every function, the company is carried by the request itself:
//   - requireAuth runs each logged-in request inside runAsCompany(user.company_id);
//   - background jobs wrap each company's work in runAsCompany(id).
// Outside any company there are no credentials, and the call is refused.
const lhdnContext = new AsyncLocalStorage();

/** Runs fn with every LHDN call inside it made as this company. */
export const runAsCompany = (companyId, fn) =>
  lhdnContext.run({ companyId: companyId ? Number(companyId) : null, baseUrl: null }, fn);

export const currentCompanyId = () => lhdnContext.getStore()?.companyId ?? null;

/** The API address for the call in progress (set when its token is obtained). */
const baseUrl = () => lhdnContext.getStore()?.baseUrl;

/**
 * When to sign (document version 1.1) — LHDN_SIGN:
 *   auto (default)  sign when the company switched it on and a certificate is loaded
 *   off             always submit unsigned version 1.0
 * LHDN validates the signature only on version 1.1; version 1.0 stays
 * accepted until LHDN announces its retirement (sdk.myinvois.hasil.gov.my/types).
 */
export const signingMode = () =>
  String(process.env.LHDN_SIGN || "auto").toLowerCase() === "off" ? "off" : "auto";

// One token per set of credentials, kept until shortly before it expires.
const tokens = new Map();
const tokenKey = (c) => `${c.source}:${c.companyId ?? ""}:${c.baseUrl}:${c.clientId}`;

/** Forget cached tokens (after credentials change). */
export const clearTokenCache = (companyId = undefined) => {
  if (companyId === undefined) return tokens.clear();
  for (const k of [...tokens.keys()]) if (k.startsWith(`company:${Number(companyId)}:`)) tokens.delete(k);
};

/** Where the owner adds the MyInvois Client ID and Secret, as the app names it. */
export const CONNECT_WHERE = "Settings → Profile → MyInvois API";

const notConfigured = () =>
  Object.assign(
    new Error(
      `LHDN is not connected for this company yet. The company owner can add the MyInvois Client ID and Secret under ${CONNECT_WHERE}.`,
    ),
    { statusCode: 400, code: "LHDN_NOT_CONFIGURED" },
  );

/**
 * Is this company connected to MyInvois, without asking MyInvois?
 *   connected  credentials saved for the server's environment (and not refused when last used)
 *   missing    none yet, or only ones saved for the other environment
 *   refused    saved, but MyInvois refused them the last time they were used
 */
export const connectionState = async (companyId) => {
  const { lastCheck, ...info } = await describeCredentials(companyId);
  const state = info.source === "none" ? "missing" : lastCheck && lastCheck.ok === false ? "refused" : "connected";
  return { state, environment: info.environment, savedForEnvironment: info.savedForEnvironment ?? null };
};

/** Asks MyInvois for a token with the given credentials (secret 2 if secret 1 is refused). */
export const requestTokenWith = async (creds) => {
  const ask = (secret) =>
    axios.post(
      `${creds.baseUrl}/connect/token`,
      new URLSearchParams({
        grant_type: "client_credentials",
        client_id: creds.clientId,
        client_secret: secret,
        scope: "InvoicingAPI",
      }),
      {
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        timeout: 20_000,
      },
    );
  // MyInvois issues two secrets so one can be rotated without downtime: if
  // the first is refused and a second is saved, try that one.
  let response;
  try {
    response = await ask(creds.secret1);
  } catch (first) {
    const refused = [400, 401].includes(first.response?.status);
    if (!refused || !creds.secret2) throw first;
    response = await ask(creds.secret2);
  }
  return {
    token: response.data.access_token,
    expiresAt: Date.now() + Number(response.data.expires_in || 3600) * 1000,
  };
};

// ── Auth ──────────────────────────────────────────────────────────────────────
export const getAccessToken = async () => {
  const creds = await resolveCredentials(currentCompanyId());
  if (!creds) throw notConfigured();
  const store = lhdnContext.getStore();
  if (store) store.baseUrl = creds.baseUrl;

  const k = tokenKey(creds);
  const cached = tokens.get(k);
  // 60 s margin: a token about to expire is not handed to a long request.
  if (cached && Date.now() < cached.expiresAt - 60_000) return cached.token;

  try {
    const fresh = await requestTokenWith(creds);
    tokens.set(k, fresh);
    console.log(
      `✓ LHDN token received (company ${creds.companyId}), expires:`,
      new Date(fresh.expiresAt).toISOString(),
    );
    // A real round trip (not a cached token): MyInvois accepts them.
    await recordCheck(creds.companyId, true, ACCEPTED_MESSAGE);
    return fresh.token;
  } catch (error) {
    console.error(
      "✗ Error fetching LHDN access token:",
      error.response?.data || error.message,
    );
    // Only a refusal says something about the credentials; a network
    // failure says nothing, so the last answer stands.
    if ([400, 401].includes(error.response?.status)) {
      await recordCheck(creds.companyId, false, explainTokenError(error));
    }
    throw error;
  }
};

/** Why a token request failed, in words for the LHDN Connection panel. */
export const explainTokenError = (e) => {
  const status = e.response?.status;
  if (status === 400 || status === 401) {
    return "MyInvois refused the Client ID or Secret. Check they were copied in full and belong to this environment (sandbox and production have different ones).";
  }
  if (["ENOTFOUND", "ECONNREFUSED", "ETIMEDOUT", "ECONNABORTED"].includes(e.code)) {
    return "MyInvois could not be reached. Check the internet connection and try again.";
  }
  return `MyInvois answered with an error (${status ?? e.code ?? e.message}).`;
};

/**
 * For the "LHDN Connection" panel: whose credentials this company uses, and
 * (with test = true) whether MyInvois accepts them right now.
 * Never returns the credentials themselves.
 */
export const checkConnection = async ({ test = false } = {}) => {
  const companyId = currentCompanyId();
  const { lastCheck, ...info } = await describeCredentials(companyId);
  const configured = info.source !== "none";
  // Without a test, the panel shows the last answer MyInvois gave (stored),
  // so it does not fall back to "Not tested" on every reload.
  const out = {
    ...info,
    configured,
    tested: Boolean(configured && lastCheck),
    ok: configured && lastCheck ? lastCheck.ok : null,
    checkedAt: configured && lastCheck ? lastCheck.at : null,
    message: !configured
      ? info.savedForEnvironment
        ? `The saved Client ID and Secret are for ${info.savedForEnvironment}, but InvoSmart now uses ${info.environment}. ` +
          `The company owner needs to add the ones from the ${info.environment === "production" ? "MyInvois portal (myinvois.hasil.gov.my)" : "sandbox portal (preprod.myinvois.hasil.gov.my)"}.`
        : "No Client ID and Secret yet, so this company cannot submit to LHDN. The company owner can add them below."
      : lastCheck?.message || "This company's own Client ID and Secret are saved. Press Test connection to check them with MyInvois.",
  };
  if (!test || !configured) return out;
  try {
    clearTokenCache(companyId ?? undefined); // a real round trip, not a cached token
    await getAccessToken();                   // records the answer (recordCheck)
    const creds = await resolveCredentials(companyId);
    const expiresAt = tokens.get(tokenKey(creds))?.expiresAt;
    return {
      ...out,
      tested: true,
      ok: true,
      checkedAt: new Date().toISOString(),
      message: ACCEPTED_MESSAGE,
      tokenExpiresAt: expiresAt ? new Date(expiresAt).toISOString() : undefined,
    };
  } catch (e) {
    // A refusal was recorded by getAccessToken; an unreachable MyInvois was not.
    return { ...out, tested: true, ok: false, checkedAt: new Date().toISOString(), message: explainTokenError(e) };
  }
};

// ── TIN Validation ────────────────────────────────────────────────
// LHDN explicitly advises AGAINST calling this before every submission:
// "It is not advised to call this API before every document submission as in
// this case this may result in these calls being flagged and throttled."
//
// So results are cached in-process for 24 hours, and callers validate a TIN
// when a client record is created or edited — not at submission time. The
// submission path reads the cached verdict stored on the client row.
const tinCache = new Map();
const TIN_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Validates a TIN against LHDN.
 * @returns {Promise<{ valid: boolean, cached: boolean, message: string }>}
 */
export const validateTaxpayer = async (tin, idType, idValue, { fresh = false } = {}) => {
  // The token first: it settles which MyInvois this company uses, and a TIN
  // found in the sandbox says nothing about production (or the reverse).
  const token = await getAccessToken();
  const key = `${baseUrl()}|${tin}|${idType}|${idValue}`.toUpperCase();
  const hit = fresh ? null : tinCache.get(key);
  if (hit && Date.now() - hit.at < TIN_CACHE_TTL_MS) {
    return { ...hit.result, cached: true };
  }
  if (LHDN_DEBUG) {
    const id = String(idValue || "");
    const masked = id.length > 5 ? id.slice(0, 4) + "*".repeat(id.length - 5) + id.slice(-1) : "****";
    console.log(`LHDN GET /taxpayer/validate/${tin}?idType=${idType}&idValue=${masked}`);
  }
  try {
    await axios.get(
      `${baseUrl()}/api/v1.0/taxpayer/validate/${encodeURIComponent(tin)}`,
      {
        params: { idType, idValue },
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
        },
        timeout: 15_000,
      },
    );
    // The API signals success purely through HTTP 200 with an empty body.
    const result = {
      valid: true,
      message: "TIN is valid and matches the provided ID",
    };
    tinCache.set(key, { at: Date.now(), result });
    return { ...result, cached: false };
  } catch (e) {
    const status = e.response?.status;
    if (LHDN_DEBUG) console.log(`  → LHDN answered HTTP ${status}:`, e.response?.data || e.message);
    if (status === 404) {
      const result = {
        valid: false,
        message: "TIN not found, or it does not match the supplied ID number",
      };
      // Negative results are cached only briefly — a taxpayer may register later.
      tinCache.set(key, {
        at: Date.now() - TIN_CACHE_TTL_MS + 15 * 60 * 1000,
        result,
      });
      return { ...result, cached: false };
    }
    if (status === 400) {
      return {
        valid: false,
        cached: false,
        message: "TIN or ID number is not in a valid format",
      };
    }
    throw translateLhdnError(e);
  }
};

/**
 * Finds a taxpayer's TIN from their ID number (BRN, NRIC, passport or army
 * number), and optionally their name (LHDN's Search Taxpayer's TIN API).
 * Every parameter given must match (LHDN joins them with AND).
 * LHDN recommends caching and at most 60 calls a minute, so answers are kept
 * like the TIN checks above: found for 24 hours, not found for 15 minutes.
 * @returns {Promise<{ found: boolean, tin?: string, message: string, cached: boolean }>}
 */
export const searchTaxpayerTin = async ({ idType, idValue, name } = {}) => {
  const token = await getAccessToken();
  const params = {};
  if (idType && idValue) Object.assign(params, { idType, idValue });
  if (name) params.taxpayerName = name;
  const key = `search|${baseUrl()}|${params.idType || ""}|${params.idValue || ""}|${params.taxpayerName || ""}`.toUpperCase();
  const hit = tinCache.get(key);
  if (hit && Date.now() - hit.at < TIN_CACHE_TTL_MS) return { ...hit.result, cached: true };
  try {
    const res = await axios.get(`${baseUrl()}/api/v1.0/taxpayer/search/tin`, {
      params,
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      timeout: 15_000,
    });
    const tin = String(res.data?.tin || "").trim();
    const result = tin
      ? { found: true, tin, message: "LHDN found the TIN for this ID number" }
      : { found: false, message: "LHDN did not return a TIN for this ID number" };
    tinCache.set(key, { at: Date.now(), result });
    return { ...result, cached: false };
  } catch (e) {
    const status = e.response?.status;
    if (status === 404) {
      const result = { found: false, message: "LHDN has no taxpayer with this ID number. Check the number and its type." };
      tinCache.set(key, { at: Date.now() - TIN_CACHE_TTL_MS + 15 * 60 * 1000, result });
      return { ...result, cached: false };
    }
    if (status === 400) {
      const text = JSON.stringify(e.response?.data || "");
      return {
        found: false, cached: false,
        message: /not conclusive/i.test(text)
          ? "More than one taxpayer matches. Enter the ID number as well as the name."
          : "The ID number is not in a format LHDN accepts for this ID type.",
      };
    }
    throw translateLhdnError(e);
  }
};

/** Clears the TIN cache (used by tests and the admin refresh action). */
export const clearTinCache = () => tinCache.clear();

// ── UBL 2.1 Document Builder ────────────────────────────────────────────
// Moved to ./ublBuilder.js so that LHDN submission and the user-facing
// JSON/XML download are generated by exactly the same code. Re-exported here
// to keep existing imports of buildUblJson working.
export { buildUblJson, buildUblXml, buildUblFile } from "./ublBuilder.js";

// ── Submit Document to LHDN ────────────────────────────────────────
// invoice = full record from loadInvoiceForUbl
// Returns { submissionUid, uuid }
//
// LHDN requires:
//   document     → base64 of the exact JSON bytes submitted
//   documentHash → SHA-256 of those same bytes, as lowercase HEX
// Both must be derived from the SAME string, so the payload is minified once
// and reused. Minification is recommended by LHDN to stay under the 300 KB
// per-document cap and to avoid the 1,000-line validation limit.
export const submitDocument = async (invoice) => {
  const token = await getAccessToken();

  let ublDoc = buildUblJson(invoice);
  let signed = false;

  // Document version 1.1 must carry an enveloped XAdES signature. v1.0 is
  // submitted unsigned. If a v1.1 document is requested but no certificate is
  // configured, fall back to 1.0 rather than sending a v1.1 document with no
  // signature — LHDN rejects that outright.
  // Signing is switched on per company (Profile → Invoice Templates →
  // "Digital signature (v1.1)", carried here as invoice.sign_requested).
  // LHDN_SIGN=off in .env overrides it for everyone.
  const wantsSignature =
    signingMode() !== "off" &&
    (String(invoice.version || "1.0") === "1.1" || invoice.sign_requested === true);
  if (wantsSignature) {
    // The issuing company's own certificate (Profile → MyInvois API).
    const creds = await resolveSigningCredentials(invoice.company_id ?? currentCompanyId());
    if (creds) {
      const result = signDocument(ublDoc, creds);
      ublDoc = result.document;
      signed = true;
      console.log(
        `  Signed with certificate ${result.certificate.subject} ` +
          `(expires ${result.certificate.validTo})`,
      );
    } else {
      console.warn(
        `  ⚠ ${invoice.invoice_number} is version 1.1 but this company has no signing ` +
          `certificate — submitting as unsigned v1.0 instead.`,
      );
      if (ublDoc.Invoice?.[0]?.InvoiceTypeCode?.[0]) {
        ublDoc.Invoice[0].InvoiceTypeCode[0].listVersionID = "1.0";
      }
    }
  }

  // The signed document's digest was computed over the document WITHOUT the
  // signature block, but the payload hash LHDN wants is over the bytes actually
  // submitted — including it. These are deliberately different values.
  const docJson = JSON.stringify(ublDoc); // minified — no whitespace
  const docBase64 = Buffer.from(docJson, "utf8").toString("base64");
  const docHash = crypto
    .createHash("sha256")
    .update(docJson, "utf8")
    .digest("hex");

  // The full document holds customer data, so it is only printed when asked
  // for (LHDN_DEBUG=true), never in normal running.
  if (LHDN_DEBUG) {
    console.log("========== LHDN DOCUMENT DEBUG ==========");
    console.log("docJson:", docJson);
    console.log("docHash:", docHash, `(${docJson.length} chars)`);
    console.log("==========================================");
  }

  // LHDN rejects any single document over 300 KB.
  const sizeKb = Buffer.byteLength(docJson, "utf8") / 1024;
  if (sizeKb > 300) {
    throw Object.assign(
      new Error(
        `Document is ${sizeKb.toFixed(0)} KB, exceeding LHDN's 300 KB limit. Split the invoice into fewer lines.`,
      ),
      { statusCode: 413 },
    );
  }

  console.log(
    `→ Submitting ${invoice.invoice_number} to LHDN ` +
      `(${sizeKb.toFixed(1)} KB, ${signed ? "signed v1.1" : "unsigned v1.0"})...`,
  );

  let response;
  try {
    response = await axios.post(
      `${baseUrl()}/api/v1.0/documentsubmissions/`,
      {
        documents: [
          {
            format: "JSON",
            document: docBase64,
            documentHash: docHash,
            codeNumber: invoice.invoice_number,
          },
        ],
      },
      {
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        timeout: 30_000,
      },
    );
  } catch (e) {
    throw translateLhdnError(e);
  }

  if (LHDN_DEBUG) {
    console.log("========== RAW LHDN SUBMISSION RESPONSE ==========");
    console.dir(response.data, { depth: null });
  }

  const { submissionUid, acceptedDocuments, rejectedDocuments } = response.data;

  if (rejectedDocuments?.length) {
    const err = rejectedDocuments[0].error;
    throw Object.assign(
      new Error(`LHDN rejected document: ${describeLhdnError(err)}`),
      { lhdnError: err, statusCode: 422 },
    );
  }

  if (!acceptedDocuments?.length) {
    throw Object.assign(
      new Error("LHDN accepted the submission but returned no document ID"),
      { statusCode: 502 },
    );
  }

  const uuid = acceptedDocuments[0]?.uuid;
  console.log(`✓ Accepted — submissionUid: ${submissionUid}, uuid: ${uuid}`);
  return { submissionUid, uuid, signed };
};

// ── Error translation ───────────────────────────────────────────
// LHDN's standard error response nests details under error.details[], each with
// a propertyPath pointing at the offending field. Flatten it into something a
// user can act on.
export const describeLhdnError = (err) => {
  if (!err) return "Unknown error";
  if (typeof err === "string") return err;

  const parts = [];
  if (err.code) parts.push(`[${err.code}]`);
  if (err.message) parts.push(err.message);

  const details = err.details || err.innerError || [];
  if (Array.isArray(details) && details.length) {
    const lines = details.slice(0, 10).map((d) => {
      const path = d.propertyPath ? `${d.propertyPath}: ` : "";
      return `  • ${path}${d.message || d.code || JSON.stringify(d)}`;
    });
    parts.push("\n" + lines.join("\n"));
    if (details.length > 10) parts.push(`\n  …and ${details.length - 10} more`);
  }
  return parts.join(" ").trim() || JSON.stringify(err);
};

/**
 * Why LHDN marked a document Invalid, as plain lines a user can act on.
 *
 * Get Submission only says "Invalid"; the reasons are in Get Document Details
 * under validationResults.validationSteps[], each failed step carrying an
 * error that may nest further errors (innerError / details).
 * https://sdk.myinvois.hasil.gov.my/einvoicingapi/08-get-document-details/
 *
 * @returns {string[]} one line per reason (empty when LHDN gave none)
 */
export const describeValidationResults = (details) => {
  const steps = details?.validationResults?.validationSteps || [];
  const lines = [];
  const seen = new Set();
  const add = (step, e) => {
    if (!e) return;
    const inner = e.innerError || e.details;
    // A step's error is often a general sentence with the precise causes
    // nested under it: keep both, general first.
    const nested = Array.isArray(inner) && inner.length ? inner : null;
    const where = e.propertyPath || e.target || "";
    const text = e.error || e.message || e.errorMs || e.code || e.errorCode || "";
    if (!text && !nested) return;
    const code = e.errorCode || e.code;
    const line =
      `${step ? step + ": " : ""}${text}` +
      (where && !String(text).includes(where) ? ` (${where})` : "") +
      (code && !String(text).includes(code) ? ` [${code}]` : "");
    if (text && !seen.has(line)) { seen.add(line); lines.push(line); }
    if (nested) nested.forEach((x) => add(step, x));
  };
  for (const s of steps) {
    if (String(s?.status).toLowerCase() !== "invalid") continue;
    const before = lines.length;
    add(s.name, s.error);
    if (lines.length === before) lines.push(`${s.name || "Validation"} failed`);
  }
  return lines.slice(0, 30);
};

/** Converts an axios error from any LHDN endpoint into a typed Error. */
export const translateLhdnError = (e) => {
  const status = e.response?.status;
  const body = e.response?.data;
  const lhdnError = body?.error || body;

  if (e.code === "ECONNABORTED" || e.code === "ETIMEDOUT") {
    return Object.assign(
      new Error(
        "LHDN MyInvois did not respond in time. It may still be processing the request, " +
        "so check the document's LHDN status before sending it again.",
      ),
      { statusCode: 504 },
    );
  }
  if (!e.response && ["ENOTFOUND", "ECONNREFUSED", "ECONNRESET", "EAI_AGAIN"].includes(e.code)) {
    return Object.assign(
      new Error("LHDN MyInvois could not be reached. Check the internet connection and try again; nothing was sent."),
      { statusCode: 503 },
    );
  }
  if (status >= 500) {
    return Object.assign(
      new Error(`LHDN MyInvois is having problems right now (HTTP ${status}). Try again later; nothing was accepted.`),
      { statusCode: 502, lhdnError },
    );
  }

  const map = {
    400: "LHDN rejected the submission structure",
    401: "LHDN authentication failed — check the client credentials",
    403: "Not permitted to submit on behalf of this taxpayer",
    413: "Submission exceeds the maximum allowed size",
    422: "LHDN validation failed",
    429: "LHDN rate limit reached — try again in a moment",
  };

  const base = map[status] || `LHDN request failed (HTTP ${status ?? "?"})`;
  const detail = lhdnError ? describeLhdnError(lhdnError) : e.message;

  // 422 DuplicateSubmission carries a Retry-After header (seconds).
  const retryAfter = e.response?.headers?.["retry-after"];

  // The same document again within 10 minutes: LHDN ignores the repeat
  // without checking it. Nothing is wrong with the document.
  if (status === 422 && /identical to a previous payload/i.test(detail || "")) {
    const secs = Number(retryAfter) || Number((detail.match(/after\s+(\d+)\s*seconds/i) || [])[1]) || 600;
    const mins = Math.max(1, Math.ceil(secs / 60));
    return Object.assign(
      new Error(`LHDN received this exact document less than 10 minutes ago, so it ignored this repeat. Nothing is wrong with the document itself. Submit it again in about ${mins} minute${mins === 1 ? "" : "s"}, or change it first.`),
      { statusCode: 429, lhdnError, retryAfter: secs, duplicate: true },
    );
  }

  return Object.assign(new Error(`${base}: ${detail}`), {
    statusCode: status === 429 || status === 422 ? status : status || 502,
    lhdnError,
    retryAfter: retryAfter ? Number(retryAfter) : undefined,
  });
};

// ── Poll Submission Status ───────────────────────────────────────
// Submit Documents returns 202 Accepted immediately; validation runs
// asynchronously. Poll GET /documentsubmissions/{submissionUid} until the
// document reports Valid or Invalid.
//
// Uses exponential backoff — LHDN recommends 100 RPM per client ID, and a tight
// fixed-interval loop across concurrent submissions burns that budget quickly.
//
// `maxWaitMs` caps the whole wait, checks included: the person who clicked
// Submit is looking at a spinner. No check starts once the time is used up,
// and each check's own timeout is cut to the time left. A document LHDN is
// still validating then ends as pending, and the background sync
// (jobs/lhdnStatusSync.js) collects its verdict.
export const pollSubmission = async (
  submissionUid,
  {
    maxAttempts = 10, intervalMs = 3000, maxIntervalMs = 15_000,
    maxWaitMs = Infinity, requestTimeoutMs = 20_000,
  } = {},
) => {
  const token = await getAccessToken();
  const deadline = Date.now() + maxWaitMs;
  let delay = intervalMs;
  let checks = 0;

  for (let i = 1; i <= maxAttempts; i++) {
    // Not enough time left to wait and still check: stop here.
    if (deadline - Date.now() <= delay) break;
    await new Promise((r) => setTimeout(r, delay));
    delay = Math.min(Math.round(delay * 1.5), maxIntervalMs);
    checks = i;

    console.log(
      `  Poll ${i}/${maxAttempts} for submission ${submissionUid}...`,
    );

    let res;
    try {
      res = await axios.get(
        `${baseUrl()}/api/v1.0/documentsubmissions/${submissionUid}`,
        {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/json",
          },
          timeout: Math.max(1000, Math.min(requestTimeoutMs, deadline - Date.now())),
        },
      );
    } catch (e) {
      // A transient poll failure should not abort the whole submission — the
      // document is already lodged with LHDN. Keep trying.
      if (e.response?.status === 429) {
        delay = Math.min(delay * 2, maxIntervalMs);
        console.warn("  Rate limited while polling, backing off");
        continue;
      }
      if (i === maxAttempts) throw translateLhdnError(e);
      continue;
    }

    const summary = res.data.documentSummary?.[0];
    const overall = res.data.overallStatus;
    if (!summary) continue;

    console.log(`  Status: ${summary.status} (submission: ${overall})`);

    if (summary.status === "Valid") {
      return {
        status: "validated",
        uuid: summary.uuid,
        longId: summary.longId,
        dateTimeValidated: summary.dateTimeValidated,
      };
    }
    if (summary.status === "Invalid") {
      throw Object.assign(
        new Error(
          `LHDN validation failed: ${describeLhdnError(summary.error)}`,
        ),
        { lhdnError: summary.error, statusCode: 422, uuid: summary.uuid },
      );
    }
    // "Submitted" / "InProgress" → keep polling.
  }

  // Not an error exactly: the document is lodged and will finish validating.
  throw Object.assign(
    new Error(
      `LHDN is still validating after ${checks} check${checks === 1 ? "" : "s"}. The document was accepted — check its status again shortly.`,
    ),
    { statusCode: 202, pending: true },
  );
};

// ── Get Document Details ────────────────────────────────────────
// Full validation result for a document UUID, including per-step validator
// results. This is the endpoint that explains WHY a document was rejected.
export const getDocumentDetails = async (uuid) => {
  const token = await getAccessToken();
  try {
    const res = await axios.get(
      `${baseUrl()}/api/v1.0/documents/${uuid}/details`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
        },
        timeout: 20_000,
      },
    );
    return res.data;
  } catch (e) {
    throw translateLhdnError(e);
  }
};

// ── Get Document ──────────────────────────────────────────────
// The document as its issuer submitted it (`document`, a JSON or XML string),
// with LHDN's summary fields. A buyer may fetch it once it is Valid or
// Cancelled; until then LHDN answers 404.
// https://sdk.myinvois.hasil.gov.my/einvoicingapi/07-get-document/
export const getDocument = async (uuid) => {
  const token = await getAccessToken();
  try {
    const res = await axios.get(
      `${baseUrl()}/api/v1.0/documents/${encodeURIComponent(uuid)}/raw`,
      {
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
        timeout: 20_000,
      },
    );
    if (LHDN_DEBUG) console.log(`LHDN GET /documents/${uuid}/raw:`, res.status, "fields:", Object.keys(res.data || {}).join(", "));
    return res.data;
  } catch (e) {
    if (LHDN_DEBUG) console.log(`LHDN GET /documents/${uuid}/raw failed:`, e.response?.status, e.response?.data || e.message);
    throw translateLhdnError(e);
  }
};

// ── Cancel Document ───────────────────────────────────────────
// A validated document can be cancelled within 72 hours of validation.
export const cancelDocument = async (uuid, reason) => {
  const token = await getAccessToken();
  try {
    const res = await axios.put(
      `${baseUrl()}/api/v1.0/documents/state/${uuid}/state`,
      {
        status: "cancelled",
        reason: String(reason || "Cancelled by issuer").slice(0, 300),
      },
      {
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        timeout: 20_000,
      },
    );
    return res.data;
  } catch (e) {
    throw translateLhdnError(e);
  }
};

// ── Reject Document ───────────────────────────────────────────
// The BUYER's side of the 72-hour window: a received document can be
// rejected once, within 72 hours of validation. Its status becomes
// "Requested for Rejection" and stays Valid until the supplier cancels it.
// https://sdk.myinvois.hasil.gov.my/einvoicingapi/04-reject-document/
export const rejectDocument = async (uuid, reason) => {
  const token = await getAccessToken();
  try {
    const res = await axios.put(
      `${baseUrl()}/api/v1.0/documents/state/${uuid}/state`,
      {
        status: "rejected",
        reason: String(reason || "Rejected by buyer").slice(0, 300),
      },
      {
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        timeout: 20_000,
      },
    );
    return res.data;
  } catch (e) {
    throw rejectError(e);
  }
};

// The Reject Document errors a buyer can act on, in plain words.
const REJECT_ERRORS = {
  OperationPeriodOver: "The 72-hour rejection window has closed. Ask the supplier for a credit, debit or refund note instead.",
  IncorrectState: "This document is no longer Valid on MyInvois, so it cannot be rejected.",
  ActiveReferencingDocuments: "Another document (such as a credit note) refers to this one. Reject that document first.",
};
const rejectError = (e) => {
  const err = translateLhdnError(e);
  const body = e.response?.data;
  const code = body?.error?.code || body?.code || body?.error?.error;
  const text = JSON.stringify(body || "");
  const known = Object.keys(REJECT_ERRORS).find((k) => k === code || text.includes(k));
  if (known) {
    err.message = REJECT_ERRORS[known];
    err.statusCode = 400;
  } else if (e.response?.status === 403) {
    err.message = "MyInvois says this company is not the recipient of the document.";
  }
  return err;
};

// ── Get Recent Documents ──────────────────────────────────────
// Documents from the last 31 days, Sent or Received. LHDN asks that this be
// used sparingly (12 requests/minute, may throttle), so callers poll it on a
// slow schedule rather than per page view.
// https://sdk.myinvois.hasil.gov.my/einvoicingapi/05-get-recent-documents/
export const getRecentDocuments = async ({ direction = "Received", from, to, pageNo = 1, pageSize = 100, status } = {}) => {
  const token = await getAccessToken();
  const params = { InvoiceDirection: direction, pageNo, pageSize };
  if (from && to) {
    params.submissionDateFrom = new Date(from).toISOString();
    params.submissionDateTo = new Date(to).toISOString();
  }
  if (status) params.status = status;
  try {
    const res = await axios.get(`${baseUrl()}/api/v1.0/documents/recent`, {
      params,
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      timeout: 30_000,
    });
    if (LHDN_DEBUG) {
      const rows = res.data?.result || [];
      console.log(`========== LHDN GET /documents/recent (${direction}) ==========`);
      console.log("request params:", params);
      console.log(`response: ${rows.length} document(s), metadata`, res.data?.metadata);
      for (const d of rows) {
        console.log(`  ${d.uuid} ${d.internalId} ${d.status} supplierTIN=${d.supplierTIN} buyerTIN=${d.buyerTIN} receiverID=${d.receiverID}`);
      }
    }
    return res.data; // { result: [...], metadata: { totalPages, totalCount } }
  } catch (e) {
    if (LHDN_DEBUG) console.log("LHDN GET /documents/recent failed:", e.response?.status, e.response?.data || e.message);
    throw translateLhdnError(e);
  }
};

/**
 * Every page of Get Recent Documents for one query. LHDN recommends at most
 * 12 requests a minute, so pages are spaced 5 s apart and capped.
 */
export const getAllRecentDocuments = async (query, { maxPages = 5, gapMs = 5000 } = {}) => {
  const all = [];
  for (let pageNo = 1; pageNo <= maxPages; pageNo++) {
    if (pageNo > 1) await new Promise((r) => setTimeout(r, gapMs));
    const data = await getRecentDocuments({ ...query, pageNo });
    all.push(...(data?.result || []));
    const totalPages = Number(data?.metadata?.totalPages) || 1;
    if (pageNo >= totalPages) break;
  }
  return all;
};
