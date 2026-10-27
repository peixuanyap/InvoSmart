import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { buildUblDocument } from "../src/services/ublBuilder.js";
import {
  computeDocDigest,
  computePropsDigest,
  formatDistinguishedName,
  isSigningConfigured,
  loadSigningCredentials,
  readCertificateInfo,
  signDocument,
  transformForSigning,
  verifyCertificateMatchesCompany,
  verifySignedDocument,
} from "../src/services/signatureService.js";
import { makeInvoice } from "./fixtures/invoice.js";

const SIGNING_ENV = [
  "LHDN_CERT_PEM",
  "LHDN_KEY_PEM",
  "LHDN_CERT_PATH",
  "LHDN_KEY_PATH",
  "LHDN_KEY_PASSWORD",
];

// A throwaway self-signed certificate carrying the identity fields LHDN checks
// (organizationIdentifier = TIN, serialNumber = BRN). Generated per run so no
// private key is ever committed; needs the openssl CLI.
let tmpDir;
let creds;
let opensslError;

try {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "invosmart-sig-"));
  const keyPath = path.join(tmpDir, "key.pem");
  const certPath = path.join(tmpDir, "cert.pem");
  execFileSync(
    "openssl",
    [
      "req", "-x509", "-newkey", "rsa:2048", "-nodes",
      "-keyout", keyPath, "-out", certPath, "-days", "30",
      "-subj",
      "/CN=InvoSmart Test/O=InvoSmart Test Sdn Bhd/C=MY" +
        "/organizationIdentifier=C25845632020/serialNumber=202001234567",
    ],
    { stdio: "ignore" },
  );
  creds = {
    certPem: fs.readFileSync(certPath, "utf8"),
    keyPem: fs.readFileSync(keyPath, "utf8"),
    certPath,
    keyPath,
  };
} catch (e) {
  opensslError = e;
}

const skip = opensslError ? "openssl CLI not available to generate a test certificate" : false;

const savedEnv = {};
const clearSigningEnv = () => {
  for (const k of SIGNING_ENV) delete process.env[k];
};

before(() => {
  for (const k of SIGNING_ENV) savedEnv[k] = process.env[k];
});

after(() => {
  for (const k of SIGNING_ENV) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
});

const signatureBlock = (signed) =>
  signed.Invoice[0].UBLExtensions[0].UBLExtension[0].ExtensionContent[0]
    .UBLDocumentSignatures[0].SignatureInformation[0].Signature[0];

describe("pure helpers", () => {
  it("formatDistinguishedName reverses Node's multi-line DN into RFC 2253 form", () => {
    assert.equal(
      formatDistinguishedName("C=MY\nO=LHDNM\nCN=Trial LHDNM Sub CA V1"),
      "CN=Trial LHDNM Sub CA V1, O=LHDNM, C=MY",
    );
    assert.equal(formatDistinguishedName(undefined), "");
  });

  it("transformForSigning strips UBLExtensions and Signature without mutating the input", () => {
    const doc = buildUblDocument(makeInvoice());
    doc.Invoice[0].UBLExtensions = [{ x: 1 }];
    doc.Invoice[0].Signature = [{ y: 2 }];

    const minified = transformForSigning(doc);
    const parsed = JSON.parse(minified);

    assert.equal(parsed.Invoice[0].UBLExtensions, undefined);
    assert.equal(parsed.Invoice[0].Signature, undefined);
    assert.ok(doc.Invoice[0].UBLExtensions, "input untouched");
    assert.ok(!/\s{2,}|\n/.test(minified), "minified");
  });

  it("computeDocDigest is base64 SHA-256 of the exact string", () => {
    const expected = crypto.createHash("sha256").update('{"a":1}').digest("base64");
    assert.equal(computeDocDigest('{"a":1}'), expected);
    assert.notEqual(computeDocDigest('{"a": 1}'), expected, "whitespace changes the digest");
  });

  it("computePropsDigest hashes the Target wrapper, not just the inner array", () => {
    const props = [{ Id: "id-xades-signed-props" }];
    const wrapped = JSON.stringify({ Target: "signature", SignedProperties: props });
    const expected = crypto.createHash("sha256").update(wrapped).digest("base64");
    assert.equal(computePropsDigest(props), expected);
  });
});

describe("credential loading", () => {
  beforeEach(clearSigningEnv);

  it("throws CERT_NOT_CONFIGURED when nothing is set", () => {
    assert.throws(() => loadSigningCredentials(), { code: "CERT_NOT_CONFIGURED" });
    assert.equal(isSigningConfigured(), false);
  });

  it("reads inline PEM env vars, expanding escaped newlines", () => {
    process.env.LHDN_CERT_PEM = "-----BEGIN CERTIFICATE-----\\nAAA\\n-----END CERTIFICATE-----";
    process.env.LHDN_KEY_PEM = "key";
    const c = loadSigningCredentials();
    assert.equal(c.certPem, "-----BEGIN CERTIFICATE-----\nAAA\n-----END CERTIFICATE-----");
    assert.equal(c.keyPassword, undefined);
  });

  it("throws CERT_NOT_FOUND when a configured path does not exist", () => {
    process.env.LHDN_CERT_PATH = path.join(os.tmpdir(), "does-not-exist.pem");
    process.env.LHDN_KEY_PATH = path.join(os.tmpdir(), "does-not-exist.key");
    assert.throws(() => loadSigningCredentials(), { code: "CERT_NOT_FOUND" });
  });

  it("reads certificate and key from file paths", { skip }, () => {
    process.env.LHDN_CERT_PATH = creds.certPath;
    process.env.LHDN_KEY_PATH = creds.keyPath;
    const c = loadSigningCredentials();
    assert.equal(c.certPem, creds.certPem);
    assert.equal(c.keyPem, creds.keyPem);
    assert.equal(isSigningConfigured(), true);
  });
});

describe("certificate inspection", { skip }, () => {
  beforeEach(clearSigningEnv);

  it("readCertificateInfo extracts the identity LHDN matches against", () => {
    const info = readCertificateInfo(creds.certPem);
    assert.equal(info.tin, "C25845632020");
    assert.equal(info.brn, "202001234567");
    assert.equal(info.commonName, "InvoSmart Test");
    assert.equal(info.country, "MY");
    assert.equal(info.isExpired, false);
    assert.match(info.serialNumber, /^\d+$/, "serial is decimal");
    assert.ok(info.subjectName.startsWith("serialNumber=202001234567, "), "RFC 2253 order");
    assert.ok(!/\s/.test(info.base64));

    const der = new crypto.X509Certificate(creds.certPem).raw;
    assert.equal(info.certDigest, crypto.createHash("sha256").update(der).digest("base64"));
  });

  it("verifyCertificateMatchesCompany accepts the matching company", () => {
    process.env.LHDN_CERT_PATH = creds.certPath;
    process.env.LHDN_KEY_PATH = creds.keyPath;
    const res = verifyCertificateMatchesCompany({ tin: "c25845632020", registration_no: "2020-0123-4567" });
    assert.deepEqual(res.problems, []);
    assert.equal(res.ok, true);
  });

  it("verifyCertificateMatchesCompany flags TIN and BRN mismatches", () => {
    process.env.LHDN_CERT_PATH = creds.certPath;
    process.env.LHDN_KEY_PATH = creds.keyPath;
    const res = verifyCertificateMatchesCompany({ tin: "C99999999990", registration_no: "201901234567" });
    assert.equal(res.ok, false);
    assert.equal(res.problems.length, 2);
    assert.match(res.problems[0], /TIN/);
    assert.match(res.problems[1], /BRN/);
  });

  it("verifyCertificateMatchesCompany reports a missing certificate", () => {
    const res = verifyCertificateMatchesCompany({ tin: "C25845632020" });
    assert.equal(res.ok, false);
    assert.deepEqual(res.problems, ["No signing certificate configured"]);
  });
});

describe("signDocument / verifySignedDocument", { skip }, () => {
  // Only version 1.1 invoices are signed in the submission flow, so the
  // listVersionID is already 1.1 when the digest is taken.
  const sign = () => signDocument(buildUblDocument(makeInvoice({ version: "1.1" })), creds);

  it("produces a document that verifies end to end", () => {
    const result = sign();
    const check = verifySignedDocument(result.document);
    assert.deepEqual(check.errors, []);
    assert.equal(check.valid, true);
    assert.deepEqual(check.checks, {
      docDigest: true,
      propsDigest: true,
      signature: true,
      certDigest: true,
      certValid: true,
    });
  });

  it("does not mutate the unsigned input", () => {
    const doc = buildUblDocument(makeInvoice());
    const before = JSON.stringify(doc);
    signDocument(doc, creds);
    assert.equal(JSON.stringify(doc), before);
  });

  it("assembles the XAdES envelope and marks the document version 1.1", () => {
    const { document, docDigest, propsDigest, signature, signingTime } = signDocument(
      buildUblDocument(makeInvoice({ version: "1.0" })),
      creds,
    );
    const inv = document.Invoice[0];
    const sig = signatureBlock(document);

    assert.equal(inv.InvoiceTypeCode[0].listVersionID, "1.1");
    assert.equal(inv.Signature[0].ID[0]._, "urn:oasis:names:specification:ubl:signature:Invoice");
    assert.equal(
      inv.UBLExtensions[0].UBLExtension[0].ExtensionURI[0]._,
      "urn:oasis:names:specification:ubl:dsig:enveloped:xades",
    );
    assert.equal(sig.SignatureValue[0]._, signature);

    const refs = sig.SignedInfo[0].Reference;
    assert.equal(refs.find((r) => r.URI === "").DigestValue[0]._, docDigest);
    assert.equal(refs.find((r) => r.URI === "#id-xades-signed-props").DigestValue[0]._, propsDigest);

    assert.match(signingTime, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  });

  it("hashes the document as it was before signing", () => {
    const doc = buildUblDocument(makeInvoice());
    const { minified, docDigest } = signDocument(doc, creds);
    assert.equal(minified, JSON.stringify(doc));
    assert.equal(docDigest, computeDocDigest(minified));
  });

  it("the signature is valid RSA-SHA256 over the minified document", () => {
    const { minified, signature } = sign();
    const ok = crypto
      .createVerify("RSA-SHA256")
      .update(minified)
      .verify(new crypto.X509Certificate(creds.certPem).publicKey, signature, "base64");
    assert.equal(ok, true);
  });

  it("detects a tampered invoice body", () => {
    const { document } = sign();
    document.Invoice[0].LegalMonetaryTotal[0].PayableAmount[0]._ = 1;
    const check = verifySignedDocument(document);
    assert.equal(check.valid, false);
    assert.equal(check.checks.docDigest, false);
    assert.equal(check.checks.signature, false);
  });

  it("detects tampered signed properties", () => {
    const { document } = sign();
    const props = signatureBlock(document).Object[0].QualifyingProperties[0].SignedProperties;
    props[0].SignedSignatureProperties[0].SigningTime[0]._ = "2000-01-01T00:00:00Z";
    const check = verifySignedDocument(document);
    assert.equal(check.valid, false);
    assert.equal(check.checks.propsDigest, false);
    assert.equal(check.checks.docDigest, true);
  });

  it("reports an unsigned document", () => {
    const check = verifySignedDocument(buildUblDocument(makeInvoice()));
    assert.equal(check.valid, false);
    assert.deepEqual(check.errors, ["No signature block found"]);
  });
});
