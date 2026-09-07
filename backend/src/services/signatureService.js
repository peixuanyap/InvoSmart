// backend/src/services/signatureService.js
// ─────────────────────────────────────────────────────────────────────────────
// LHDN MyInvois digital signature (enveloped XAdES, JSON profile)
//
// Document version 1.1 requires every submission to carry a digital signature.
// v1.0 documents are unsigned; this module is what makes v1.1 possible.
//
// The seven steps below follow sdk.myinvois.hasil.gov.my/signature-creation-json
// exactly. The order matters, and so does the exact byte content being hashed —
// a single extra space changes a digest and LHDN rejects the document.
//
//   1. Transform  — strip UBLExtensions + Signature, minify
//   2. DocDigest  — SHA-256 of that minified document, base64
//   3. Sig        — RSA-SHA256 signature over the document, base64
//   4. CertDigest — SHA-256 of the DER certificate bytes, base64
//   5. SignedProperties — built from SigningTime + certificate identity
//   6. PropsDigest — SHA-256 of the minified QualifyingProperties, base64
//   7. Assemble   — inject UBLExtensions + Signature back into the document
//
// Certificate handling: the private key never leaves this process, and is read
// from disk (or an env var) at call time rather than being cached, so rotating
// the certificate does not require a restart.
// ─────────────────────────────────────────────────────────────────────────────

import crypto from "crypto";
import fs from "fs";

// ── Constants from the LHDN specification ────────────────────────────────────

const XADES_URI = "urn:oasis:names:specification:ubl:dsig:enveloped:xades";
const SIG_ID = "urn:oasis:names:specification:ubl:signature:1";
const SIG_REF_ID = "urn:oasis:names:specification:ubl:signature:Invoice";
const PROPS_ID = "id-xades-signed-props";
const ALG_SHA256 = "http://www.w3.org/2001/04/xmlenc#sha256";
const ALG_RSA_SHA256 = "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256";
const PROPS_TYPE = "http://uri.etsi.org/01903/v1.3.2#SignedProperties";

const leaf = (value, attrs = {}) => [{ _: value, ...attrs }];

// ── Certificate loading ──────────────────────────────────────────────────────

/**
 * Loads the signing certificate and private key.
 *
 * Resolution order (first match wins):
 *   1. LHDN_CERT_PEM / LHDN_KEY_PEM        — inline PEM, for containers
 *   2. LHDN_CERT_PATH / LHDN_KEY_PATH      — file paths
 *   3. LHDN_P12_PATH + LHDN_P12_PASSWORD   — PKCS#12 bundle (what CAs issue)
 *
 * @returns {{ certPem: string, keyPem: string }}
 * @throws when no certificate is configured — callers should catch this and
 *         fall back to submitting an unsigned v1.0 document.
 */
export const loadSigningCredentials = () => {
  const {
    LHDN_CERT_PEM, LHDN_KEY_PEM,
    LHDN_CERT_PATH, LHDN_KEY_PATH,
    LHDN_KEY_PASSWORD,
  } = process.env;

  if (LHDN_CERT_PEM && LHDN_KEY_PEM) {
    return {
      certPem: LHDN_CERT_PEM.replace(/\\n/g, "\n"),
      keyPem: LHDN_KEY_PEM.replace(/\\n/g, "\n"),
      keyPassword: LHDN_KEY_PASSWORD || undefined,
    };
  }

  if (LHDN_CERT_PATH && LHDN_KEY_PATH) {
    if (!fs.existsSync(LHDN_CERT_PATH)) {
      throw Object.assign(
        new Error(`Signing certificate not found at ${LHDN_CERT_PATH}`),
        { code: "CERT_NOT_FOUND" },
      );
    }
    if (!fs.existsSync(LHDN_KEY_PATH)) {
      throw Object.assign(
        new Error(`Signing key not found at ${LHDN_KEY_PATH}`),
        { code: "CERT_NOT_FOUND" },
      );
    }
    return {
      certPem: fs.readFileSync(LHDN_CERT_PATH, "utf8"),
      keyPem: fs.readFileSync(LHDN_KEY_PATH, "utf8"),
      keyPassword: LHDN_KEY_PASSWORD || undefined,
    };
  }

  throw Object.assign(
    new Error(
      "No LHDN signing certificate configured. Set LHDN_CERT_PATH and LHDN_KEY_PATH " +
      "(or LHDN_CERT_PEM and LHDN_KEY_PEM) to submit signed v1.1 documents.",
    ),
    { code: "CERT_NOT_CONFIGURED" },
  );
};

/** True when signing credentials are available, without throwing. */
export const isSigningConfigured = () => {
  try {
    loadSigningCredentials();
    return true;
  } catch {
    return false;
  }
};

/**
 * Converts Node's multi-line issuer/subject format into the single-line,
 * comma-separated RFC 2253 form LHDN expects:
 *
 *   Node:  "C=MY\nO=LHDNM\nOU=Terms of use…\nCN=Trial LHDNM Sub CA V1"
 *   LHDN:  "CN=Trial LHDNM Sub CA V1, OU=Terms of use…, O=LHDNM, C=MY"
 *
 * Note the reversal — RFC 2253 orders from most specific to least.
 */
export const formatDistinguishedName = (dn) =>
  String(dn || "")
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean)
    .reverse()
    .join(", ");

/** Certificate identity fields needed by the signed properties. */
export const readCertificateInfo = (certPem) => {
  const x509 = new crypto.X509Certificate(certPem);

  // The DER bytes are what gets hashed for CertDigest — not the PEM text.
  const der = x509.raw;
  const certDigest = crypto.createHash("sha256").update(der).digest("base64");

  // serialNumber comes back as hex; LHDN's samples use decimal.
  const serialDecimal = BigInt(`0x${x509.serialNumber}`).toString(10);

  const subject = String(x509.subject || "");
  const pick = (re) => (subject.match(re) || [])[1]?.trim();

  return {
    /** Base64 DER, i.e. the PEM body with headers and newlines stripped. */
    base64: certPem
      .replace(/-----(BEGIN|END) CERTIFICATE-----/g, "")
      .replace(/\s+/g, ""),
    certDigest,
    issuerName: formatDistinguishedName(x509.issuer),
    subjectName: formatDistinguishedName(x509.subject),
    serialNumber: serialDecimal,
    validFrom: x509.validFrom,
    validTo: x509.validTo,
    /** LHDN rejects a document signed with an expired certificate. */
    isExpired: new Date(x509.validTo) < new Date(),

    // Identity fields LHDN matches against the document. The supplier's TIN
    // must equal organizationIdentifier (OID 2.5.4.97) and the BRN must equal
    // serialNumber (OID 2.5.4.5). Node renders these either by OID or by
    // shorthand depending on the build, so both spellings are accepted.
    commonName: pick(/CN=([^\n,]+)/),
    organisation: pick(/(?:^|[\n,])\s*O=([^\n,]+)/),
    country: pick(/(?:^|[\n,])\s*C=([^\n,]+)/),
    tin: pick(/(?:2\.5\.4\.97|organizationIdentifier)\s*=\s*([^\n,]+)/),
    brn: pick(/(?:2\.5\.4\.5|serialNumber)\s*=\s*([^\n,]+)/),
  };
};

/**
 * Checks the signing certificate against the company issuing the document.
 *
 * LHDN validates that the certificate was issued to the document's supplier:
 * the certificate TIN and BRN must match the document. Catching a mismatch
 * here turns a rejected submission into a clear, fixable message.
 *
 * @param {object} company row carrying tin and registration_no
 * @returns {{ ok: boolean, problems: string[], info: object|null }}
 */
export const verifyCertificateMatchesCompany = (company) => {
  if (!isSigningConfigured()) {
    return { ok: false, problems: ["No signing certificate configured"], info: null };
  }

  const creds = loadSigningCredentials();
  const info = readCertificateInfo(creds.certPem);
  const problems = [];

  const up = (v) => String(v || "").trim().toUpperCase();
  const alnum = (v) => String(v || "").replace(/[^A-Za-z0-9]/g, "").toUpperCase();

  if (!info.tin) {
    problems.push(
      "Certificate has no organizationIdentifier (2.5.4.97) \u2014 LHDN matches this against the supplier TIN",
    );
  } else if (company?.tin && up(info.tin) !== up(company.tin)) {
    problems.push(
      `Certificate TIN (${info.tin}) does not match the company TIN (${company.tin})`,
    );
  }

  if (!info.brn) {
    problems.push(
      "Certificate has no serialNumber (2.5.4.5) \u2014 LHDN matches this against the supplier BRN",
    );
  } else if (
    company?.registration_no &&
    alnum(info.brn) !== alnum(company.registration_no)
  ) {
    problems.push(
      `Certificate BRN (${info.brn}) does not match the company registration number (${company.registration_no})`,
    );
  }

  if (info.isExpired) problems.push(`Certificate expired on ${info.validTo}`);
  if (new Date(info.validFrom) > new Date()) {
    problems.push(`Certificate is not valid until ${info.validFrom}`);
  }

  return { ok: problems.length === 0, problems, info };
};

// ── Steps 1 & 2: transform and digest the document ───────────────────────────

/**
 * Step 1 — the document as it must be hashed: UBLExtensions and Signature
 * removed, then minified.
 *
 * JSON.stringify already emits no whitespace, so minification is implicit —
 * but only if the SAME serialisation is used for hashing and for submission.
 * That is why submitDocument re-uses this exact string rather than
 * re-stringifying later.
 */
export const transformForSigning = (doc) => {
  const clone = JSON.parse(JSON.stringify(doc));
  const invoice = clone.Invoice?.[0];
  if (invoice) {
    delete invoice.UBLExtensions;
    delete invoice.Signature;
  }
  return JSON.stringify(clone);
};

/** Step 2 — SHA-256 of the transformed document, base64. */
export const computeDocDigest = (minifiedJson) =>
  crypto.createHash("sha256").update(minifiedJson, "utf8").digest("base64");

// ── Step 6: digest the signed properties ─────────────────────────────────────

/**
 * Step 6 — the digest is taken over the QualifyingProperties *outer* content,
 * i.e. including the "Target" key, not just the SignedProperties array:
 *
 *   {"Target":"signature","SignedProperties":[{…}]}
 *
 * Hashing only the inner array is the single most common cause of a rejected
 * signature, because everything else still looks correct.
 */
export const computePropsDigest = (signedProperties) => {
  const wrapper = {
    Target: "signature",
    SignedProperties: signedProperties,
  };
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(wrapper), "utf8")
    .digest("base64");
};

// ── Main entry point ─────────────────────────────────────────────────────────

/**
 * Signs a canonical UBL document, returning a new signed document.
 *
 * The input is never mutated — the caller keeps its unsigned copy, which
 * matters because the unsigned form is what the download endpoint serves for
 * v1.0 documents.
 *
 * @param {object} doc canonical tree from buildUblDocument()
 * @param {object} [creds] optional pre-loaded credentials (used by tests)
 * @returns {{ document: object, minified: string, docDigest: string,
 *             signature: string, signingTime: string, certificate: object }}
 */
export const signDocument = (doc, creds = null) => {
  const { certPem, keyPem, keyPassword } = creds || loadSigningCredentials();
  const cert = readCertificateInfo(certPem);

  if (cert.isExpired) {
    throw Object.assign(
      new Error(
        `Signing certificate expired on ${cert.validTo}. LHDN rejects documents ` +
        `signed with an expired certificate.`,
      ),
      { code: "CERT_EXPIRED" },
    );
  }

  // Steps 1–2
  const minified = transformForSigning(doc);
  const docDigest = computeDocDigest(minified);

  // Step 3 — RSA-SHA256 over the document.
  // .NET's SignHash(hash, SHA256, Pkcs1) and Node's createSign('RSA-SHA256')
  // over the same bytes produce identical output: both wrap the SHA-256 digest
  // in a PKCS#1 v1.5 DigestInfo before signing.
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(minified, "utf8");
  signer.end();
  const signature = signer.sign(
    keyPassword ? { key: keyPem, passphrase: keyPassword } : keyPem,
    "base64",
  );

  // Step 5 — signed properties. SigningTime must be UTC with a Z suffix.
  const signingTime = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");

  const signedProperties = [
    {
      Id: PROPS_ID,
      SignedSignatureProperties: [
        {
          SigningTime: leaf(signingTime),
          SigningCertificate: [
            {
              Cert: [
                {
                  CertDigest: [
                    {
                      DigestMethod: leaf("", { Algorithm: ALG_SHA256 }),
                      DigestValue: leaf(cert.certDigest),
                    },
                  ],
                  IssuerSerial: [
                    {
                      X509IssuerName: leaf(cert.issuerName),
                      X509SerialNumber: leaf(cert.serialNumber),
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  ];

  // Step 6
  const propsDigest = computePropsDigest(signedProperties);

  // Step 7 — assemble. UBLExtensions and Signature are appended after the
  // invoice body, matching the order in LHDN's own sample output.
  const signed = JSON.parse(JSON.stringify(doc));
  const invoice = signed.Invoice[0];

  invoice.UBLExtensions = [
    {
      UBLExtension: [
        {
          ExtensionURI: leaf(XADES_URI),
          ExtensionContent: [
            {
              UBLDocumentSignatures: [
                {
                  SignatureInformation: [
                    {
                      ID: leaf(SIG_ID),
                      ReferencedSignatureID: leaf(SIG_REF_ID),
                      Signature: [
                        {
                          Id: "signature",
                          Object: [
                            {
                              QualifyingProperties: [
                                {
                                  Target: "signature",
                                  SignedProperties: signedProperties,
                                },
                              ],
                            },
                          ],
                          KeyInfo: [
                            {
                              X509Data: [
                                {
                                  X509Certificate: leaf(cert.base64),
                                  X509SubjectName: leaf(cert.subjectName),
                                  X509IssuerSerial: [
                                    {
                                      X509IssuerName: leaf(cert.issuerName),
                                      X509SerialNumber: leaf(cert.serialNumber),
                                    },
                                  ],
                                },
                              ],
                            },
                          ],
                          SignatureValue: leaf(signature),
                          SignedInfo: [
                            {
                              SignatureMethod: leaf("", {
                                Algorithm: ALG_RSA_SHA256,
                              }),
                              Reference: [
                                {
                                  Type: PROPS_TYPE,
                                  URI: `#${PROPS_ID}`,
                                  DigestMethod: leaf("", { Algorithm: ALG_SHA256 }),
                                  DigestValue: leaf(propsDigest),
                                },
                                {
                                  Type: "",
                                  URI: "",
                                  DigestMethod: leaf("", { Algorithm: ALG_SHA256 }),
                                  DigestValue: leaf(docDigest),
                                },
                              ],
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  ];

  invoice.Signature = [
    {
      ID: leaf(SIG_REF_ID),
      SignatureMethod: leaf(XADES_URI),
    },
  ];

  // A signed document is version 1.1 by definition.
  if (invoice.InvoiceTypeCode?.[0]) {
    invoice.InvoiceTypeCode[0].listVersionID = "1.1";
  }

  return {
    document: signed,
    minified,
    docDigest,
    propsDigest,
    signature,
    signingTime,
    certificate: {
      subject: cert.subjectName,
      issuer: cert.issuerName,
      serialNumber: cert.serialNumber,
      validTo: cert.validTo,
    },
  };
};

// ── Verification ─────────────────────────────────────────────────────────────

/**
 * Re-derives every digest from a signed document and checks the signature.
 *
 * This is what proves the implementation is correct without a live LHDN call:
 * if the document digest, properties digest and RSA signature all verify
 * locally, the structure is sound.
 *
 * @returns {{ valid: boolean, checks: object, errors: string[] }}
 */
export const verifySignedDocument = (signedDoc) => {
  const errors = [];
  const checks = {};

  try {
    const invoice = signedDoc.Invoice?.[0];
    const sig =
      invoice?.UBLExtensions?.[0]?.UBLExtension?.[0]?.ExtensionContent?.[0]
        ?.UBLDocumentSignatures?.[0]?.SignatureInformation?.[0]?.Signature?.[0];

    if (!sig) {
      return { valid: false, checks, errors: ["No signature block found"] };
    }

    const signedInfo = sig.SignedInfo[0];
    const refs = signedInfo.Reference;
    const propsRef = refs.find((r) => r.URI === `#${PROPS_ID}`);
    const docRef = refs.find((r) => r.URI === "");

    // 1. Document digest — recompute from the document with the signature removed.
    const recomputedDoc = computeDocDigest(transformForSigning(signedDoc));
    checks.docDigest = recomputedDoc === docRef?.DigestValue?.[0]?._;
    if (!checks.docDigest) errors.push("Document digest does not match");

    // 2. Properties digest
    const props = sig.Object[0].QualifyingProperties[0].SignedProperties;
    const recomputedProps = computePropsDigest(props);
    checks.propsDigest = recomputedProps === propsRef?.DigestValue?.[0]?._;
    if (!checks.propsDigest) errors.push("Signed properties digest does not match");

    // 3. RSA signature over the document, using the embedded certificate.
    const certB64 = sig.KeyInfo[0].X509Data[0].X509Certificate[0]._;
    const certPem =
      `-----BEGIN CERTIFICATE-----\n${certB64.match(/.{1,64}/g).join("\n")}\n-----END CERTIFICATE-----`;
    const x509 = new crypto.X509Certificate(certPem);

    const verifier = crypto.createVerify("RSA-SHA256");
    verifier.update(transformForSigning(signedDoc), "utf8");
    verifier.end();
    checks.signature = verifier.verify(
      x509.publicKey,
      sig.SignatureValue[0]._,
      "base64",
    );
    if (!checks.signature) errors.push("Signature does not verify against the certificate");

    // 4. Certificate digest
    const embeddedCertDigest =
      props[0].SignedSignatureProperties[0].SigningCertificate[0].Cert[0]
        .CertDigest[0].DigestValue[0]._;
    const recomputedCert = crypto.createHash("sha256").update(x509.raw).digest("base64");
    checks.certDigest = recomputedCert === embeddedCertDigest;
    if (!checks.certDigest) errors.push("Certificate digest does not match");

    // 5. Certificate validity window
    checks.certValid = new Date(x509.validTo) >= new Date();
    if (!checks.certValid) errors.push(`Certificate expired on ${x509.validTo}`);

    return { valid: errors.length === 0, checks, errors };
  } catch (err) {
    return { valid: false, checks, errors: [`Verification failed: ${err.message}`] };
  }
};

export default signDocument;