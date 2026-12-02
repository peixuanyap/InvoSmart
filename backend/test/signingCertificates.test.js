// Each company signs with its own certificate (version 1.1).
// LHDN only accepts a signature whose certificate carries the seller's TIN
// (organizationIdentifier) and BRN (serialNumber): sdk.myinvois.hasil.gov.my/signature.
// Certificates here are made on the fly with node-forge; nothing real is used.
import { describe, it, mock, before, afterEach } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import forge from "node-forge";

process.env.CREDENTIALS_KEY ||= "test-credentials-key-for-signing";

const { default: pool } = await import("../src/config/db.js");
const certs = await import("../src/services/signingCertificates.js");
const { signDocument, verifySignedDocument, readCertificateInfo } = await import("../src/services/signatureService.js");
const { buildUblDocument } = await import("../src/services/ublBuilder.js");
const { makeInvoice } = await import("./fixtures/invoice.js");

const COMPANY = { id: 1, tin: "C25845632020", registration_no: "202001234567" };

/** A certificate like a Malaysian CA issues, as a password-protected .p12. */
const makeCert = ({ tin = COMPANY.tin, brn = COMPANY.registration_no, days = 365, startDaysAgo = 1, password = "secret123" } = {}) => {
  const keys = forge.pki.rsa.generateKeyPair(2048);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = "0" + crypto.randomBytes(8).toString("hex");
  cert.validity.notBefore = new Date(Date.now() - startDaysAgo * 864e5);
  cert.validity.notAfter = new Date(Date.now() + days * 864e5);
  const attrs = [
    { name: "commonName", value: "Contoh Sdn Bhd" },
    { name: "organizationName", value: "Contoh Sdn Bhd" },
    { name: "countryName", value: "MY" },
    ...(tin ? [{ type: "2.5.4.97", value: tin }] : []),
    ...(brn ? [{ name: "serialNumber", value: brn }] : []),
  ];
  cert.setSubject(attrs);
  cert.setIssuer([{ name: "commonName", value: "Test CA" }, { name: "countryName", value: "MY" }]);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  const p12 = forge.pkcs12.toPkcs12Asn1(keys.privateKey, [cert], password, { algorithm: "3des" });
  return {
    p12: Buffer.from(forge.asn1.toDer(p12).getBytes(), "binary"),
    certPem: forge.pki.certificateToPem(cert),
    keyPem: forge.pki.privateKeyToPem(keys.privateKey),
    password,
  };
};

/** A tiny stand-in for the two tables the service touches. */
const fakeDb = () => {
  const store = new Map();
  return mock.method(pool, "query", async (sql, params = []) => {
    if (/FROM companies/.test(sql)) return { rows: params[0] === COMPANY.id ? [COMPANY] : [] };
    if (/INSERT INTO company_signing_certificates/.test(sql)) {
      store.set(params[0], { cert_pem: params[1], key_pem_enc: params[2], uploaded_at: new Date(), uploaded_by_name: "Owner" });
      return { rowCount: 1, rows: [] };
    }
    if (/DELETE FROM company_signing_certificates/.test(sql)) return { rowCount: store.delete(params[0]) ? 1 : 0 };
    if (/FROM company_signing_certificates/.test(sql)) return { rows: store.has(params[0]) ? [store.get(params[0])] : [] };
    throw new Error("unexpected query: " + sql);
  });
};

let good;
before(() => { good = makeCert(); });
afterEach(() => mock.restoreAll());

describe("opening an uploaded certificate", () => {
  it("reads a .p12 / .pfx with its password", () => {
    const pair = certs.openCertificateFile(good.p12, good.password);
    assert.ok(certs.keyMatches(pair.certPem, pair.keyPem));
    assert.equal(readCertificateInfo(pair.certPem).tin, COMPANY.tin);
  });

  it("says so when the password is wrong", () => {
    assert.throws(() => certs.openCertificateFile(good.p12, "wrong"), /password does not open/);
  });

  it("reads a PEM file holding the certificate and key", () => {
    const pair = certs.openCertificateFile(Buffer.from(good.certPem + good.keyPem), "");
    assert.ok(certs.keyMatches(pair.certPem, pair.keyPem));
  });

  it("refuses a PEM file with only the certificate", () => {
    assert.throws(() => certs.openCertificateFile(Buffer.from(good.certPem), ""), /no private key/);
  });

  it("refuses a key that belongs to another certificate", () => {
    const other = makeCert();
    assert.throws(() => certs.openCertificateFile(Buffer.from(good.certPem + other.keyPem), ""), /does not belong/);
  });

  it("refuses something that is not a certificate", () => {
    assert.throws(() => certs.openCertificateFile(Buffer.from("hello"), "x"), /could not be read/);
    assert.throws(() => certs.openCertificateFile(Buffer.alloc(0), "x"), /Choose the certificate file/);
  });
});

describe("matching the certificate to the company", () => {
  it("accepts the company's own certificate", () => {
    assert.deepEqual(certs.certificateProblems(readCertificateInfo(good.certPem), COMPANY), []);
  });

  it("flags another company's TIN and BRN", () => {
    const other = makeCert({ tin: "C99999999990", brn: "201901000001" });
    const problems = certs.certificateProblems(readCertificateInfo(other.certPem), COMPANY);
    assert.equal(problems.length, 2);
    assert.match(problems[0], /TIN C99999999990/);
    assert.match(problems[1], /registration number 201901000001/);
  });

  it("flags a certificate without TIN or BRN, and an expired one", () => {
    const bare = makeCert({ tin: null, brn: null });
    assert.equal(certs.certificateProblems(readCertificateInfo(bare.certPem), COMPANY).length, 2);
    const old = makeCert({ days: -1, startDaysAgo: 400 });
    assert.match(certs.certificateProblems(readCertificateInfo(old.certPem), COMPANY).join(" "), /expired/);
  });
});

describe("storing a company's certificate", () => {
  it("saves it with the private key encrypted, and signs with it", async () => {
    const q = fakeDb();
    const saved = await certs.saveCompanyCertificate(COMPANY.id, 7, good.p12, good.password);
    assert.equal(saved.tin, COMPANY.tin);
    assert.equal(saved.valid, true);

    const insert = q.mock.calls.find((c) => /INSERT INTO company_signing_certificates/.test(c.arguments[0]));
    const [, , keyEnc] = insert.arguments[1];
    assert.match(keyEnc, /^v1:/);                                       // encrypted
    assert.ok(!keyEnc.includes("PRIVATE KEY"));
    assert.ok(!insert.arguments[1].includes(good.password));           // the password is not kept

    const creds = await certs.resolveSigningCredentials(COMPANY.id);
    assert.equal(creds.source, "company");
    const signed = signDocument(buildUblDocument(makeInvoice({ version: "1.1" })), creds);
    assert.equal(verifySignedDocument(signed.document).valid, true);
  });

  it("refuses another company's certificate and saves nothing", async () => {
    const q = fakeDb();
    const other = makeCert({ tin: "C99999999990" });
    await assert.rejects(() => certs.saveCompanyCertificate(COMPANY.id, 7, other.p12, other.password), (e) => {
      assert.equal(e.statusCode, 400);
      assert.match(e.message, /Nothing was saved/);
      return true;
    });
    assert.ok(!q.mock.calls.some((c) => /INSERT/.test(c.arguments[0])));
  });

  it("describes it without the key, and forgets it when removed", async () => {
    fakeDb();
    await certs.saveCompanyCertificate(COMPANY.id, 7, good.p12, good.password);
    const d = await certs.describeCompanyCertificate(COMPANY.id);
    assert.equal(d.configured, true);
    assert.deepEqual(d.problems, []);
    assert.ok(!JSON.stringify(d).includes("PRIVATE KEY"));

    assert.equal(await certs.deleteCompanyCertificate(COMPANY.id), true);
    assert.deepEqual(await certs.describeCompanyCertificate(COMPANY.id), { configured: false });
  });
});

describe("which certificate signs", () => {
  const saveEnv = { ...process.env };
  afterEach(() => { for (const k of ["LHDN_CERT_PEM", "LHDN_KEY_PEM"]) { if (saveEnv[k] === undefined) delete process.env[k]; else process.env[k] = saveEnv[k]; } });

  it("nothing at all: documents go out unsigned", async () => {
    fakeDb();
    delete process.env.LHDN_CERT_PEM;
    assert.equal(await certs.resolveSigningCredentials(COMPANY.id), null);
  });

  it("a server .env certificate is used only for the company it was issued to", async () => {
    fakeDb();
    process.env.LHDN_CERT_PEM = good.certPem;
    process.env.LHDN_KEY_PEM = good.keyPem;
    assert.equal((await certs.resolveSigningCredentials(COMPANY.id)).source, "server");
    assert.equal(await certs.resolveSigningCredentials(2), null);       // another company: not theirs
  });

  it("the company's own certificate wins over the server one", async () => {
    fakeDb();
    const server = makeCert();
    process.env.LHDN_CERT_PEM = server.certPem;
    process.env.LHDN_KEY_PEM = server.keyPem;
    await certs.saveCompanyCertificate(COMPANY.id, 7, good.p12, good.password);
    const creds = await certs.resolveSigningCredentials(COMPANY.id);
    assert.equal(creds.source, "company");
    assert.equal(creds.certPem.replace(/\r/g, ""), certs.openCertificateFile(good.p12, good.password).certPem.replace(/\r/g, ""));
  });
});
