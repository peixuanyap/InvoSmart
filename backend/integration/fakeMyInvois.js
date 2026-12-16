// backend/integration/fakeMyInvois.js
// ─────────────────────────────────────────────────────────────────────────────
// A small stand-in for LHDN MyInvois, used only by the integration tests.
// It answers the calls InvoSmart makes (token, TIN check, submit, submission
// status, document details, cancel, reject, recent documents) for two test
// taxpayers, and behaves like the real API in the ways the tests rely on:
//   - each Client ID / Secret belongs to one taxpayer (one TIN);
//   - a document whose supplier TIN is not the caller's own is Invalid;
//   - a document containing the text FORCE-INVALID is Invalid
//     ("Buyer TIN is not valid"), so rejection handling can be tested;
//   - the buyer (the other taxpayer) sees it under Received, and may reject;
//   - the TIN check knows every TIN except UNKNOWN_TIN.
// It never talks to LHDN. Real sandbox runs are the LH-xx cases in the test sheet.
// ─────────────────────────────────────────────────────────────────────────────
import http from "node:http";
import express from "express";

export const TAXPAYERS = {
  "client-A": { secret: "secret-A", tin: "C11111111110", brn: "202001000001", name: "Alpha Sdn Bhd" },
  "client-B": { secret: "secret-B", tin: "C22222222220", brn: "202001000002", name: "Beta Sdn Bhd" },
};

/** The one TIN the TIN check cannot find. */
export const UNKNOWN_TIN = "C99999999990";

export const startFakeMyInvois = async () => {
  const app = express();
  app.use(express.json({ limit: "10mb" }));
  app.use(express.urlencoded({ extended: true }));

  const docs = new Map();
  const calls = [];
  let n = 0;
  const who = (req) => {
    const t = (req.headers.authorization || "").replace("Bearer ", "");
    return t.startsWith("tok-") ? t.slice(4) : null;
  };

  app.use((req, _res, next) => { calls.push({ method: req.method, path: req.path, client: who(req) }); next(); });

  app.post("/connect/token", (req, res) => {
    const c = TAXPAYERS[req.body.client_id];
    if (!c || c.secret !== req.body.client_secret) return res.status(400).json({ error: "invalid_client" });
    res.json({ access_token: `tok-${req.body.client_id}`, expires_in: 3600 });
  });

  app.use("/api", (req, res, next) => (TAXPAYERS[who(req)] ? next() : res.status(401).json({ error: "unauthorized" })));

  // Every TIN is "registered" except UNKNOWN_TIN, which MyInvois cannot find (ERR406's cause).
  // Like the real API, an NRIC is only matched as 12 plain digits (no dashes).
  app.get("/api/v1.0/taxpayer/validate/:tin", (req, res) => {
    const nricWithDashes = String(req.query.idType).toUpperCase() === "NRIC" && /\D/.test(String(req.query.idValue));
    res.status(req.params.tin.toUpperCase() === UNKNOWN_TIN || nricWithDashes ? 404 : 200).end();
  });

  app.post("/api/v1.0/documentsubmissions/", (req, res) => {
    const accepted = [];
    for (const d of req.body.documents || []) {
      const text = Buffer.from(d.document, "base64").toString("utf8");
      const uuid = `UUID${++n}`;
      const owner = who(req);
      const buyer = Object.keys(TAXPAYERS).find((id) => id !== owner && text.includes(TAXPAYERS[id].tin)) || null;
      const invalid = !text.includes(TAXPAYERS[owner].tin)
        ? "Supplier TIN does not belong to the authenticated taxpayer"
        : /FORCE-INVALID/.test(text) ? "Buyer TIN is not valid" : null;
      docs.set(uuid, { uuid, internalId: d.codeNumber, owner, buyer, status: invalid ? "Invalid" : "Valid", invalid, longId: `LONG${n}`, at: new Date().toISOString(), text });
      accepted.push({ uuid, invoiceCodeNumber: d.codeNumber });
    }
    res.status(202).json({ submissionUid: `SUB${n}`, acceptedDocuments: accepted, rejectedDocuments: [] });
  });

  app.get("/api/v1.0/documentsubmissions/:uid", (req, res) => {
    const d = docs.get("UUID" + req.params.uid.slice(3));
    if (!d) return res.status(404).json({});
    res.json({ submissionUid: req.params.uid, documentCount: 1, overallStatus: d.status,
      documentSummary: [{ uuid: d.uuid, status: d.status, longId: d.longId, internalId: d.internalId, dateTimeValidated: d.at }] });
  });

  app.get("/api/v1.0/documents/recent", (req, res) => {
    const me = who(req);
    if (req.query.InvoiceDirection === "Received") {
      const inbox = [...docs.values()].filter((d) => d.buyer === me);
      return res.json({ result: inbox.map((d) => ({ uuid: d.uuid, longId: d.longId, internalId: d.internalId, typeName: "Invoice", status: d.status,
        supplierName: TAXPAYERS[d.owner].name, supplierTin: TAXPAYERS[d.owner].tin, buyerTin: TAXPAYERS[d.buyer].tin, total: 200,
        dateTimeIssued: d.at, dateTimeValidated: d.at, rejectRequestDateTime: d.rejectAt, documentStatusReason: d.reason })),
        metadata: { totalPages: 1, totalCount: inbox.length } });
    }
    const sent = [...docs.values()].filter((d) => d.owner === me);
    res.json({ result: sent.map((d) => ({ uuid: d.uuid, status: d.status, cancelDateTime: d.cancelAt, rejectRequestDateTime: d.rejectAt,
      documentStatusReason: d.reason, buyerName: d.buyer ? TAXPAYERS[d.buyer].name : null })), metadata: { totalPages: 1, totalCount: sent.length } });
  });

  app.get("/api/v1.0/documents/:uuid/details", (req, res) => {
    const d = docs.get(req.params.uuid);
    if (!d || d.owner !== who(req)) return res.status(404).json({ error: "not found" });
    res.json({ uuid: d.uuid, status: d.status, longId: d.longId, dateTimeValidated: d.at,
      validationResults: { status: d.status, validationSteps: d.invalid
        ? [{ name: "Step03-ValidateTaxpayer", status: "Invalid", error: { error: d.invalid } }]
        : [{ name: "Step01-ValidateStructure", status: "Valid" }] } });
  });

  // Get Document (raw): the issuer or the buyer may read it.
  app.get("/api/v1.0/documents/:uuid/raw", (req, res) => {
    const d = docs.get(req.params.uuid);
    if (!d || (d.owner !== who(req) && d.buyer !== who(req))) return res.status(404).json({ error: "not found" });
    res.json({ uuid: d.uuid, longId: d.longId, status: d.status, document: d.text });
  });

  app.put("/api/v1.0/documents/state/:uuid/state", (req, res) => {
    const d = docs.get(req.params.uuid);
    if (d && req.body.status === "rejected") {
      if (d.buyer !== who(req)) return res.status(403).json({ error: "only the buyer can reject" });
      d.rejectAt = new Date().toISOString(); d.reason = req.body.reason;
      return res.json({ uuid: d.uuid, status: "Valid" });
    }
    if (!d || d.owner !== who(req)) return res.status(404).json({});
    d.status = "Cancelled"; d.reason = req.body.reason; d.cancelAt = new Date().toISOString();
    res.json({ uuid: d.uuid, status: "Cancelled" });
  });

  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}`;
  return {
    url,
    calls: () => calls.slice(),
    /** Cancels a document as if done on the MyInvois portal, outside InvoSmart. */
    portalCancel: (uuid) => { const d = docs.get(uuid); d.status = "Cancelled"; d.reason = "Cancelled on portal"; d.cancelAt = new Date().toISOString(); },
    close: () => new Promise((r) => server.close(r)),
  };
};
