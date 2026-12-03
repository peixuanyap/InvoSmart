// backend/src/services/lhdnCredentials.js
// ─────────────────────────────────────────────────────────────────────────────
// Each company's own MyInvois API credentials.
//
// A Client ID and Secret belong to ONE taxpayer: LHDN only accepts documents
// whose supplier is the taxpayer that owns them. So every company registered
// here needs its own pair, taken from its own MyInvois portal.
//
//   - Stored in company_lhdn_credentials, one row per company.
//   - The secrets are encrypted (AES-256-GCM) before they reach the database
//     and are never sent back to the browser; the Client ID is shown masked.
//   - Only the company owner (the person who registered the company, role
//     super_admin) may save or remove them. Other admins see the status only.
//   - There is no shared server-wide pair: a company with no saved credentials
//     cannot reach LHDN, and is told to add them. A shared pair would let one
//     company submit under another's TIN, which LHDN rejects.
// ─────────────────────────────────────────────────────────────────────────────
import crypto from "crypto";
import pool from "../config/db.js";

// LHDN's two API addresses. They can be overridden in .env
// (LHDN_SANDBOX_URL / LHDN_PRODUCTION_URL) if LHDN ever moves them, or to
// point at a stand-in server when testing.
export const ENVIRONMENTS = {
  sandbox: process.env.LHDN_SANDBOX_URL || "https://preprod-api.myinvois.hasil.gov.my",
  production: process.env.LHDN_PRODUCTION_URL || "https://api.myinvois.hasil.gov.my",
};

/**
 * The LHDN environment this server works in: LHDN_ENVIRONMENT in .env,
 * "sandbox" (the default) or "production". It is decided by whoever runs the
 * server, not by each company: a test server stays on sandbox, the live one is
 * set to production. Read on each call, so .env is always loaded first.
 */
export const activeEnvironment = () =>
  String(process.env.LHDN_ENVIRONMENT || "sandbox").trim().toLowerCase() === "production" ? "production" : "sandbox";

/** "sandbox" | "production" | "not_configured" for a base URL. */
export const environmentOf = (url) => {
  if (!url) return "not_configured";
  return /preprod/i.test(String(url)) ? "sandbox" : "production";
};

// ── Encryption ───────────────────────────────────────────────────────────────
// Key: CREDENTIALS_KEY in .env (any long random text). Without it the key is
// derived from JWT_SECRET, so the feature works out of the box — but then
// changing JWT_SECRET makes stored secrets unreadable (they must be re-entered).
const keyMaterial = () => process.env.CREDENTIALS_KEY || process.env.JWT_SECRET || "";

export const canEncrypt = () => keyMaterial().length >= 8;

const key = () => {
  if (!canEncrypt()) {
    throw Object.assign(
      new Error("Set CREDENTIALS_KEY in backend/.env before saving LHDN credentials."),
      { statusCode: 500 },
    );
  }
  return crypto.createHash("sha256").update(`invosmart-lhdn:${keyMaterial()}`).digest();
};

/** text → "v1:<iv>:<tag>:<data>" (base64 parts). */
export const encryptSecret = (plain) => {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const data = Buffer.concat([cipher.update(String(plain), "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64"), cipher.getAuthTag().toString("base64"), data.toString("base64")].join(":");
};

/** The reverse; throws when the key changed or the value was tampered with. */
export const decryptSecret = (stored) => {
  const [version, iv, tag, data] = String(stored || "").split(":");
  if (version !== "v1" || !iv || !tag || !data) throw new Error("Stored secret is not readable");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]).toString("utf8");
};

export const maskClientId = (id) => (id ? `${String(id).slice(0, 6)}…` : null);

// ── Storage ──────────────────────────────────────────────────────────────────

const rowFor = async (companyId) => {
  if (!companyId) return null;
  const { rows } = await pool.query(
    `SELECT c.company_id, c.environment, c.client_id, c.client_secret1_enc, c.client_secret2_enc,
            c.updated_at, c.last_check_ok, c.last_check_at, c.last_check_message,
            u.name AS updated_by_name
       FROM company_lhdn_credentials c
       LEFT JOIN users u ON u.id = c.updated_by
      WHERE c.company_id = $1`,
    [companyId],
  );
  return rows[0] || null;
};

/** The credentials a company saved, or null when it has none. */
export const resolveCredentials = async (companyId) => {
  const row = await rowFor(companyId);
  // Credentials saved for the other environment (e.g. sandbox ones after the
  // server moved to production) do not work there: the company must add new ones.
  if (row && row.environment === activeEnvironment()) {
    return {
      source: "company",
      companyId: Number(companyId),
      baseUrl: ENVIRONMENTS[activeEnvironment()],
      clientId: row.client_id,
      secret1: decryptSecret(row.client_secret1_enc),
      secret2: row.client_secret2_enc ? decryptSecret(row.client_secret2_enc) : null,
    };
  }
  return null;
};

/** What the LHDN Connection panel may show — never a secret. */
export const describeCredentials = async (companyId) => {
  const row = await rowFor(companyId);
  const environment = activeEnvironment();
  if (row && row.environment === environment) {
    return {
      source: "company",
      environment,
      clientId: maskClientId(row.client_id),
      hasSecondSecret: Boolean(row.client_secret2_enc),
      updatedAt: row.updated_at,
      updatedBy: row.updated_by_name || null,
      lastCheck: row.last_check_at
        ? { ok: row.last_check_ok, at: row.last_check_at, message: row.last_check_message }
        : null,
    };
  }
  return {
    source: "none", environment, clientId: null, hasSecondSecret: false, updatedAt: null, updatedBy: null, lastCheck: null,
    // Saved for the other environment: shown so the owner knows why they must enter new ones.
    savedForEnvironment: row ? row.environment : null,
  };
};

/** Checks what the owner typed. Returns the cleaned values or throws a 400. */
export const cleanCredentialInput = ({ clientId, clientSecret1, clientSecret2 } = {}) => {
  const bad = (message) => Object.assign(new Error(message), { statusCode: 400 });
  // Always the server's environment (LHDN_ENVIRONMENT); a company cannot choose.
  const env = activeEnvironment();
  const id = String(clientId || "").trim();
  const s1 = String(clientSecret1 || "").trim();
  const s2 = String(clientSecret2 || "").trim();
  if (!id) throw bad("Enter the Client ID.");
  if (!s1) throw bad("Enter Client Secret 1.");
  if (id.length > 200 || s1.length > 500 || s2.length > 500) throw bad("One of the values is too long to be a MyInvois credential.");
  if (/\s/.test(id) || /\s/.test(s1) || /\s/.test(s2)) throw bad("Credentials cannot contain spaces. Copy them again from the MyInvois portal.");
  return { environment: env, clientId: id, secret1: s1, secret2: s2 || null };
};

/**
 * Saves (or replaces) a company's credentials. `check` is what MyInvois said
 * when they were tried just before saving ({ ok, message }), or null when it
 * could not be reached; new credentials never inherit the old ones' result.
 */
export const saveCredentials = async (companyId, userId, { environment, clientId, secret1, secret2 }, check = null) => {
  await pool.query(
    `INSERT INTO company_lhdn_credentials
       (company_id, environment, client_id, client_secret1_enc, client_secret2_enc, updated_by, updated_at,
        last_check_ok, last_check_at, last_check_message)
     VALUES ($1, $2, $3, $4, $5, $6, NOW(), $7::boolean, CASE WHEN $7::boolean IS NULL THEN NULL ELSE NOW() END, $8)
     ON CONFLICT (company_id) DO UPDATE SET
       environment = EXCLUDED.environment,
       client_id = EXCLUDED.client_id,
       client_secret1_enc = EXCLUDED.client_secret1_enc,
       client_secret2_enc = EXCLUDED.client_secret2_enc,
       updated_by = EXCLUDED.updated_by,
       updated_at = NOW(),
       last_check_ok = EXCLUDED.last_check_ok,
       last_check_at = EXCLUDED.last_check_at,
       last_check_message = EXCLUDED.last_check_message`,
    [companyId, environment, clientId, encryptSecret(secret1), secret2 ? encryptSecret(secret2) : null, userId,
     check ? check.ok : null, check ? check.message : null],
  );
};

/**
 * Records MyInvois's answer to a company's credentials: a Test connection, or
 * any real token request the system makes (submitting, the background checks).
 * Best effort: a failure to record never fails the call that asked.
 */
export const recordCheck = async (companyId, ok, message) => {
  if (!companyId) return;
  try {
    await pool.query(
      `UPDATE company_lhdn_credentials
          SET last_check_ok = $2, last_check_at = NOW(), last_check_message = $3
        WHERE company_id = $1`,
      [companyId, ok, message],
    );
  } catch (e) {
    console.warn(`Could not record the LHDN connection check for company ${companyId}: ${e.message}`);
  }
};

export const deleteCredentials = async (companyId) => {
  const { rowCount } = await pool.query(`DELETE FROM company_lhdn_credentials WHERE company_id = $1`, [companyId]);
  return rowCount > 0;
};

/** Companies that have their own credentials (for the background checks). */
export const companiesWithOwnCredentials = async () => {
  const { rows } = await pool.query(`SELECT company_id FROM company_lhdn_credentials ORDER BY company_id`);
  return rows.map((r) => r.company_id);
};
