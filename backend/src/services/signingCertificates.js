// backend/src/services/signingCertificates.js
// ─────────────────────────────────────────────────────────────────────────────
// Each company's own digital signature certificate (e-Invoice version 1.1).
//
// LHDN checks that the certificate belongs to the seller on the document:
// its organizationIdentifier must be the seller's TIN and its serialNumber the
// seller's BRN (sdk.myinvois.hasil.gov.my/signature). So, like the MyInvois
// Client ID and Secret, every company uploads its own certificate.
//
//   - The owner uploads the .p12 / .pfx file their certificate authority
//     issued (or a PEM file holding the certificate and its key) with its
//     password, on Profile → MyInvois API.
//   - It is checked before anything is kept: the password opens it, the key
//     belongs to the certificate, it is in date, and its TIN and BRN are this
//     company's. A certificate that LHDN would reject is never stored.
//   - Kept in company_signing_certificates, one row per company. The private
//     key is encrypted (AES-256-GCM, the same key as the Client Secret); the
//     password is not kept at all. The certificate itself is public.
// ─────────────────────────────────────────────────────────────────────────────
import crypto from "crypto";
import forge from "node-forge";
import pool from "../config/db.js";
import { encryptSecret, decryptSecret, canEncrypt } from "./lhdnCredentials.js";
import { readCertificateInfo, loadSigningCredentials } from "./signatureService.js";

const bad = (message) => Object.assign(new Error(message), { statusCode: 400 });

/** Largest file accepted: real certificate bundles are a few kilobytes. */
export const MAX_CERT_BYTES = 64 * 1024;

// ── Reading what was uploaded ────────────────────────────────────────────────

/** A PKCS#12 bundle (.p12 / .pfx) → { certPem, keyPem }. */
const fromPkcs12 = (bytes, password) => {
  let p12;
  try {
    const asn1 = forge.asn1.fromDer(forge.util.createBuffer(bytes.toString("binary")));
    p12 = forge.pkcs12.pkcs12FromAsn1(asn1, false, password || "");
  } catch (e) {
    if (/mac|password|invalid/i.test(e.message || "")) {
      throw bad("The password does not open this certificate file. Check it and try again.");
    }
    throw bad("This file could not be read as a .p12 or .pfx certificate.");
  }
  const certBags = p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] || [];
  const keyBags = [
    ...(p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag] || []),
    ...(p12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag] || []),
  ];
  const key = keyBags.find((b) => b.key)?.key;
  if (!key) throw bad("This file has no private key in it. Export the certificate again with its private key.");
  // A bundle often carries the CA chain too: keep the certificate that matches the key.
  const keyPem = forge.pki.privateKeyToPem(key);
  const certs = certBags.map((b) => b.cert).filter(Boolean).map((c) => forge.pki.certificateToPem(c));
  const certPem = certs.find((c) => keyMatches(c, keyPem)) || certs[0];
  if (!certPem) throw bad("This file has no certificate in it.");
  return { certPem, keyPem };
};

/** A PEM file holding the certificate and its private key. */
const fromPem = (text, password) => {
  const certPem = (text.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) || []);
  const keyBlock = (text.match(/-----BEGIN (?:RSA |ENCRYPTED )?PRIVATE KEY-----[\s\S]+?-----END (?:RSA |ENCRYPTED )?PRIVATE KEY-----/) || [])[0];
  if (!certPem.length) throw bad("No certificate was found in this file.");
  if (!keyBlock) throw bad("This file has no private key in it. Upload the .p12 / .pfx file, or a PEM file with the key.");
  let keyPem;
  try {
    // Re-export unencrypted; it is encrypted again (AES-GCM) before storage.
    keyPem = crypto.createPrivateKey({ key: keyBlock, passphrase: password || undefined })
      .export({ type: "pkcs8", format: "pem" });
  } catch {
    throw bad("The password does not open the private key in this file.");
  }
  return { certPem: certPem.find((c) => keyMatches(c, keyPem)) || certPem[0], keyPem };
};

/** Does this private key belong to this certificate? */
export const keyMatches = (certPem, keyPem) => {
  try {
    const pub = new crypto.X509Certificate(certPem).publicKey.export({ type: "spki", format: "der" });
    const fromKey = crypto.createPublicKey(keyPem).export({ type: "spki", format: "der" });
    return Buffer.compare(pub, fromKey) === 0;
  } catch {
    return false;
  }
};

/**
 * Opens an uploaded certificate file. `file` is its bytes (Buffer).
 * Returns { certPem, keyPem } or throws a 400 with a message for the user.
 */
export const openCertificateFile = (file, password) => {
  if (!file?.length) throw bad("Choose the certificate file to upload.");
  if (file.length > MAX_CERT_BYTES) throw bad("This file is too large to be a certificate.");
  const text = file.toString("utf8");
  const pair = text.includes("-----BEGIN") ? fromPem(text, password) : fromPkcs12(file, password);
  if (!keyMatches(pair.certPem, pair.keyPem)) {
    throw bad("The private key in this file does not belong to its certificate.");
  }
  return pair;
};

/**
 * What LHDN would object to about this certificate for this company.
 * company: { tin, registration_no }.
 */
export const certificateProblems = (info, company) => {
  const problems = [];
  const up = (v) => String(v || "").trim().toUpperCase();
  const alnum = (v) => String(v || "").replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  if (!info.tin) problems.push("The certificate has no TIN (organizationIdentifier), so LHDN cannot match it to your company.");
  else if (company?.tin && up(info.tin) !== up(company.tin)) {
    problems.push(`The certificate is for TIN ${info.tin}, but this company's TIN is ${company.tin}.`);
  }
  if (!info.brn) problems.push("The certificate has no registration number (serialNumber), so LHDN cannot match it to your company.");
  else if (company?.registration_no && alnum(info.brn) !== alnum(company.registration_no)) {
    problems.push(`The certificate is for registration number ${info.brn}, but this company's is ${company.registration_no}.`);
  }
  if (info.isExpired) problems.push(`The certificate expired on ${new Date(info.validTo).toDateString()}.`);
  if (new Date(info.validFrom) > new Date()) problems.push(`The certificate is not valid until ${new Date(info.validFrom).toDateString()}.`);
  return problems;
};

// ── Storage ──────────────────────────────────────────────────────────────────

const companyRow = async (companyId) => {
  const { rows } = await pool.query(`SELECT id, tin, registration_no FROM companies WHERE id = $1`, [companyId]);
  return rows[0] || null;
};

/**
 * Checks and saves an uploaded certificate for a company, replacing any
 * earlier one. Throws a 400 (nothing saved) when LHDN would reject it.
 */
export const saveCompanyCertificate = async (companyId, userId, file, password) => {
  if (!canEncrypt()) {
    throw Object.assign(new Error("Set CREDENTIALS_KEY in backend/.env before uploading a certificate."), { statusCode: 500 });
  }
  const { certPem, keyPem } = openCertificateFile(file, password);
  const info = readCertificateInfo(certPem);
  const company = await companyRow(companyId);
  const problems = certificateProblems(info, company);
  if (problems.length) throw Object.assign(bad(problems.join(" ") + " Nothing was saved."), { problems });

  await pool.query(
    `INSERT INTO company_signing_certificates
       (company_id, cert_pem, key_pem_enc, subject, issuer, serial_number, cert_tin, cert_brn,
        valid_from, valid_to, uploaded_by, uploaded_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NOW())
     ON CONFLICT (company_id) DO UPDATE SET
       cert_pem = EXCLUDED.cert_pem, key_pem_enc = EXCLUDED.key_pem_enc,
       subject = EXCLUDED.subject, issuer = EXCLUDED.issuer, serial_number = EXCLUDED.serial_number,
       cert_tin = EXCLUDED.cert_tin, cert_brn = EXCLUDED.cert_brn,
       valid_from = EXCLUDED.valid_from, valid_to = EXCLUDED.valid_to,
       uploaded_by = EXCLUDED.uploaded_by, uploaded_at = NOW()`,
    [companyId, certPem, encryptSecret(keyPem), info.subjectName, info.issuerName, info.serialNumber,
     info.tin || null, info.brn || null, new Date(info.validFrom), new Date(info.validTo), userId],
  );
  return describe(info);
};

export const deleteCompanyCertificate = async (companyId) => {
  const { rowCount } = await pool.query(`DELETE FROM company_signing_certificates WHERE company_id = $1`, [companyId]);
  return rowCount > 0;
};

/** The company's certificate and key, ready to sign with, or null. */
export const loadCompanyCertificate = async (companyId) => {
  if (!companyId) return null;
  const { rows } = await pool.query(
    `SELECT cert_pem, key_pem_enc FROM company_signing_certificates WHERE company_id = $1`,
    [companyId],
  );
  if (!rows[0]) return null;
  return { certPem: rows[0].cert_pem, keyPem: decryptSecret(rows[0].key_pem_enc), source: "company" };
};

/** What the MyInvois API tab shows about a certificate — never the key. */
const describe = (info, extra = {}) => ({
  configured: true,
  source: "company",
  valid: !info.isExpired,
  subject: info.subjectName,
  issuer: info.issuerName,
  organisation: info.organisation || null,
  tin: info.tin || null,
  brn: info.brn || null,
  validFrom: info.validFrom,
  validTo: info.validTo,
  daysLeft: Math.floor((new Date(info.validTo) - Date.now()) / 86_400_000),
  ...extra,
});

/** The certificate a company uploaded, described, or { configured: false }. */
export const describeCompanyCertificate = async (companyId) => {
  const { rows } = await pool.query(
    `SELECT s.cert_pem, s.uploaded_at, u.name AS uploaded_by_name
       FROM company_signing_certificates s
       LEFT JOIN users u ON u.id = s.uploaded_by
      WHERE s.company_id = $1`,
    [companyId],
  );
  if (!rows[0]) return { configured: false };
  const info = readCertificateInfo(rows[0].cert_pem);
  const company = await companyRow(companyId);
  return describe(info, {
    uploadedAt: rows[0].uploaded_at,
    uploadedBy: rows[0].uploaded_by_name || null,
    // The company's TIN or BRN may have been edited since the upload.
    problems: certificateProblems(info, company),
  });
};

// ── Which certificate signs a company's documents ───────────────────────────

/**
 * The certificate to sign this company's documents with, or null (they go
 * out unsigned, as version 1.0).
 *
 *   1. the certificate the company uploaded on Profile → MyInvois API;
 *   2. otherwise a server certificate in .env (LHDN_CERT_PEM / LHDN_CERT_PATH),
 *      but only for the company it was issued to: LHDN rejects a document
 *      signed with another taxpayer's certificate.
 */
export const resolveSigningCredentials = async (companyId) => {
  const own = await loadCompanyCertificate(companyId);
  if (own) return own;
  let env;
  try {
    env = loadSigningCredentials();
  } catch {
    return null;
  }
  const info = readCertificateInfo(env.certPem);
  const company = companyId ? await companyRow(companyId) : null;
  if (!company || certificateProblems(info, company).length) return null;
  return { ...env, source: "server" };
};
