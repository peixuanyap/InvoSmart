// backend/src/services/lhdnErrorGuide.js
// ─────────────────────────────────────────────────────────────────────────────
// Plain-language explanations of LHDN MyInvois rejection reasons.
//
// LHDN's own message stays on screen as the official reason; this adds "what
// went wrong" and "how to fix it" underneath, with buttons for the fix.
//
// Known error codes are explained from a table written from LHDN's
// validator error reference pages (sdk.myinvois.hasil.gov.my/
// documentvalidationrules/*-validator-error/, SDK 1.0). Reasons with no code
// in the table go to the LLM in the ai-service (POST /explain), and its answer
// is cached, so each distinct message is explained once. If the LLM is off or
// unreachable, a short explanation of the validator step is used instead.
// ─────────────────────────────────────────────────────────────────────────────

import crypto from "node:crypto";
import pool from "../config/db.js";
import { explainErrors } from "./aiService.js";

const clean = (v) => String(v ?? "").trim();

/** party: 'customer' | 'supplier' — which side of the document the code is about. */
export const GUIDE = {
  // Taxpayer validator
  ERR206: { party: "any", topic: "tin", title: "ID number does not match the TIN",
    what: "The TIN exists, but the NRIC or army number given with it is not the one LHDN has for that taxpayer.",
    fix: ["Check the ID number against the person's IC or official records.", "Confirm the ID type (NRIC, passport, army) is the right one.", "Look the TIN up on MyTax or with LHDN's Search TIN to confirm the pair."] },
  ERR208: { party: "supplier", topic: "tin", title: "Wrong general TIN for a foreign supplier",
    what: "EI00000000020 is LHDN's general TIN for foreign buyers only. A foreign supplier takes EI00000000030.",
    fix: ["Change the supplier's TIN to EI00000000030, or to their own TIN if they have one."] },
  ERR211: { party: "supplier", topic: "tin", title: "Wrong general TIN for a foreign supplier",
    what: "A consolidated document gave a foreign supplier the buyers' general TIN EI00000000020.",
    fix: ["Use EI00000000030 for a foreign supplier."] },
  ERR213: { party: "supplier", topic: "tin", title: "Wrong general TIN for a foreign supplier",
    what: "EI00000000010 is for the Malaysian general public, not for a foreign supplier.",
    fix: ["Use EI00000000030 for a foreign supplier, or their own TIN if they have one."] },
  ERR217: { party: "supplier", topic: "tin", title: "General public TIN used for a supplier",
    what: "On a self-billed e-Invoice the supplier must be identified by their own TIN, not the general public TIN EI00000000010.",
    fix: ["Find the supplier's real TIN (LHDN Search TIN or MyTax) and enter it."] },
  ERR220: { party: "supplier", topic: "tin", title: "Foreign supplier needs EI00000000030",
    what: "In a self-billed e-Invoice with a foreign supplier, the general TIN must be EI00000000030.",
    fix: ["Change the supplier's TIN to EI00000000030."] },
  ERR222: { party: "any", topic: "tin", title: "Wrong general TIN for an NRIC holder",
    what: "With an NRIC or army ID, the only general TIN LHDN allows is EI00000000010.",
    fix: ["Use EI00000000010, or the person's own TIN."] },
  ERR228: { party: "any", topic: "tin", title: "General public TIN on a normal e-Invoice",
    what: "EI00000000010 is for consolidated e-Invoices; this document needs the party's own TIN.",
    fix: ["Enter the party's real TIN.", "If the sale really is to the general public, include it in the monthly consolidated e-Invoice instead."] },
  ERR229: { party: "customer", topic: "tin", title: "Supplier's general TIN used for a buyer",
    what: "EI00000000030 is reserved for foreign suppliers, but it was put on the buyer.",
    fix: ["For a foreign buyer use EI00000000020; otherwise use the buyer's own TIN."] },
  ERR236: { party: "any", topic: "tin", title: "General public TIN without an ID",
    what: "EI00000000010 with the ID set to NA is only allowed on consolidated e-Invoices (classification 004).",
    fix: ["Enter the party's real TIN and ID number, or put the sale in the consolidated e-Invoice."] },
  ERR237: { party: "customer", topic: "tin", title: "General TIN with a real BRN",
    what: "The buyer has a real business registration number, so they must also be given their real TIN, not EI00000000010.",
    fix: ["Look up the buyer's TIN that matches the BRN and enter it."] },
  ERR246: { party: "any", topic: "tin", title: "TIN and ID type don't belong together",
    what: "The ID exists, but LHDN does not link this TIN to that type of ID.",
    fix: ["Check the TIN and the ID type together (BRN for companies, NRIC for individuals).", "Validate the pair with LHDN before resubmitting."] },
  ERR255: { party: "any", topic: "tin", title: "Government general TIN with a BRN",
    what: "EI00000000040 is only valid when the BRN is NA.",
    fix: ["Set the BRN to NA, or use the body's own TIN and BRN."] },
  ERR401: { party: "supplier", topic: "tin", title: "Supplier TIN not recognised",
    what: "LHDN could not match the supplier's TIN, although the supplier's registration number is valid. Usually the TIN is mistyped or belongs to someone else.",
    fix: ["Get the current TIN from MyTax or LHDN's Search TIN.", "Make sure the TIN and the registration number belong to the same taxpayer."] },
  ERR406: { party: "customer", topic: "tin", title: "Buyer TIN not recognised",
    what: "LHDN could not match the buyer's TIN with the buyer's registration number (BRN / NRIC / passport). Either the TIN is mistyped, or it belongs to a different taxpayer than the ID given.",
    fix: ["Check the buyer's TIN and registration number together.", "Validate the pair with LHDN before resubmitting.", "If the buyer is foreign or has no TIN, use LHDN's general TIN for their category instead."] },
  // Code validator
  CV302: { party: "any", topic: "code", title: "Code not in LHDN's list",
    what: "A code on the document (for example a classification, unit, tax type or country code) is not one LHDN accepts.",
    fix: ["Pick the code from the list in the form rather than typing it.", "Check the line items and party details for an outdated code."] },
  CV316: { party: "any", topic: "address", title: "Malaysian state with a foreign country",
    what: "A Malaysian state code (01–16) was used with a country other than Malaysia.",
    fix: ["For a Malaysian address set the country to MYS.", "For a foreign address choose state 17 (Not Applicable)."] },
  CV317: { party: "any", topic: "address", title: "State 17 on a Malaysian address",
    what: "State code 17 (Not Applicable) is only for foreign addresses and consolidated e-Invoices.",
    fix: ["Choose the actual Malaysian state (01–16) for this address."] },
  // Core fields validator
  CF345: { party: "supplier", topic: "address", title: "Supplier address line too long", what: "An address line is longer than 150 characters.", fix: ["Split the address over the three address lines."] },
  CF346: { party: "customer", topic: "address", title: "Buyer address line too long", what: "An address line is longer than 150 characters.", fix: ["Split the address over the three address lines."] },
  CF378: { party: "document", topic: "document", title: "Currency missing", what: "The document has no currency code.", fix: ["Choose the invoice currency."] },
  CF400: { party: "any", topic: "contact", title: "E-mail too long", what: "The e-mail address is longer than 320 characters.", fix: ["Shorten the e-mail address."] },
  CF401: { party: "any", topic: "contact", title: "E-mail not valid", what: "The e-mail address is not in a valid format.", fix: ["Correct the e-mail address (name@example.com)."] },
  CF404: { party: "any", topic: "address", title: "City too long", what: "The city name is longer than 50 characters.", fix: ["Shorten the city name."] },
  CF405: { party: "any", topic: "address", title: "Postcode too long", what: "A Malaysian postcode has at most 5 digits; other countries at most 50 characters.", fix: ["Correct the postcode."] },
  CF406: { party: "any", topic: "tax", title: "SST number not valid", what: "The SST registration number has characters LHDN does not allow. Only dashes and semicolons are allowed, with at most two numbers.", fix: ["Correct the SST number, or enter NA if not registered."] },
  CF407: { party: "supplier", topic: "tax", title: "Tourism tax number not valid", what: "The tourism tax (TTX) number has characters LHDN does not allow.", fix: ["Remove special characters other than dashes, or enter NA if not registered."] },
  CF408: { party: "any", topic: "contact", title: "Phone number too short", what: "The phone number has fewer than 8 characters.", fix: ["Enter the full phone number with area code."] },
  CF409: { party: "any", topic: "contact", title: "Phone number too long", what: "The phone number has more than 20 characters.", fix: ["Shorten the phone number."] },
  CF410: { party: "any", topic: "contact", title: "Phone number not valid", what: "The phone number has characters other than digits and a leading +.", fix: ["Remove spaces, dashes and brackets."] },
  CF411: { party: "any", topic: "contact", title: "E-mail not valid", what: "The e-mail address is invalid or longer than 320 characters.", fix: ["Correct the e-mail address."] },
  CF412: { party: "supplier", topic: "tax", title: "Tourism tax number not valid", what: "The tourism tax number is too long or has characters LHDN does not allow.", fix: ["Use at most 17 characters, with dashes only."] },
  // Referenced documents validator
  DR303: { party: "document", topic: "reference", title: "Original document not usable", what: "The document referenced (the original invoice) is not in a status that allows a note against it, for example Invalid or cancelled.", fix: ["Reference an original e-Invoice that LHDN has validated and that is not cancelled."] },
  DR304: { party: "document", topic: "reference", title: "Original document not found", what: "LHDN could not find the referenced document's UUID, or it is not a valid document.", fix: ["Make sure the original was validated in the same LHDN environment (sandbox or production)."] },
  DR307: { party: "supplier", topic: "reference", title: "Supplier differs from the original", what: "The supplier on this note is not the supplier on the original document.", fix: ["Issue the note from the same supplier as the original."] },
  DR308: { party: "customer", topic: "reference", title: "Buyer differs from the original", what: "The buyer on this note is not the buyer on the original document.", fix: ["Use the same buyer (TIN and ID) as the original invoice."] },
  DR313: { party: "document", topic: "reference", title: "Original number does not match", what: "The original document's number does not match the UUID given.", fix: ["Reference the original by its own number and UUID together."] },
  DR319: { party: "document", topic: "reference", title: "Original document does not exist", what: "LHDN has no document with the referenced UUID.", fix: ["Check the original was validated, in the same environment."] },
  // Duplicate document validator
  DV302: { party: "document", topic: "duplicate", title: "Duplicate document", what: "LHDN already has a document with the same type, issue date and time, number and supplier, sent within the last 2 hours.", fix: ["If it was already accepted, do not send it again.", "If it is a different sale, give it a new number."] },
  // Currency validator
  DC501: { party: "document", topic: "currency", title: "Tax in a different currency", what: "A tax amount is in a currency other than the tax currency.", fix: ["Keep all amounts in the invoice currency."] },
  DC502: { party: "document", topic: "currency", title: "Amount in a different currency", what: "Some amounts are in a currency other than the invoice currency.", fix: ["Keep all amounts in the invoice currency."] },
  DC510: { party: "document", topic: "currency", title: "Currency mismatch", what: "The foreign source currency differs from the invoice currency.", fix: ["Use one currency for the whole invoice."] },
  DC512: { party: "document", topic: "currency", title: "Tax currency not valid", what: "The tax currency must be MYR or the invoice currency.", fix: ["Use MYR or the invoice currency for tax."] },
  // Signature validator
  DS301: { party: "company", topic: "signature", title: "Signature missing", what: "The document was expected to be digitally signed but has no signature.", fix: ["Check the company's digital certificate in the profile, or turn digital signature off."] },
  DS303: { party: "company", topic: "signature", title: "Signing time missing", what: "The digital signature has no signing time.", fix: ["Upload the certificate again in the company profile and resubmit."] },
  DS310: { party: "company", topic: "signature", title: "Certificate belongs to someone else", what: "The certificate used to sign does not belong to the company submitting.", fix: ["Use the company's own certificate."] },
  DS311: { party: "company", topic: "signature", title: "Certificate TIN differs", what: "The TIN in the certificate does not match the company's TIN.", fix: ["Use the certificate issued for this company's TIN."] },
  DS322: { party: "company", topic: "signature", title: "Document changed after signing", what: "The signed content does not match the document; it changed after signing.", fix: ["Submit again so the document is signed in its final form."] },
};

/** What each LHDN validator step checks, for a reason with no known code. */
const STEPS = [
  [/structure/i, "The document's format is not what LHDN expects. This is usually a software issue; resubmit, and report it if it happens again."],
  [/core field/i, "A required field is missing or in the wrong format (lengths, e-mail, phone, postcode, registration numbers)."],
  [/signature/i, "The digital signature could not be verified. Check the company's certificate in the profile."],
  [/taxpayer/i, "LHDN could not match a party's tax details: the TIN, the ID number, or the pair together."],
  [/referenc/i, "The original document this one refers to is missing, not validated, or for different parties."],
  [/code/i, "A code on the document (classification, unit, tax type, state or country) is not one LHDN accepts."],
  [/duplicate/i, "LHDN already received a document with the same details in the last 2 hours."],
  [/currency/i, "Amounts or tax are in a currency that does not match the invoice currency."],
];

export const CODE_RE = /\b(ERR\d{3}|CV\d{3}|CF\d{3}|DR\d{3}|DV\d{3}|DC\d{3}|DS\d{3})\b/;

/** Pulls the code, validator step and field path out of one stored reason. */
export const parseReason = (text) => {
  const t = clean(text);
  const code = (t.match(/#([A-Z]{2,3}\d{3})\b/) || t.match(CODE_RE) || [])[1] || null;
  const step = (t.match(/^(Step\d+-[^:]+):/) || [])[1] || null;
  const path = (t.match(/\((document\.[^)]+)\)/) || [])[1] || null;
  const party = /AccountingCustomerParty/i.test(path || "") ? "customer"
    : /AccountingSupplierParty/i.test(path || "") ? "supplier"
      : /InvoiceLine/i.test(path || "") ? "line" : null;
  // "Step05-Invalid Taxpayer Profile Validator [Error05]": the step's own
  // headline, which a more precise reason below it explains.
  const generic = !code && /\[Error\d+\]\s*$/.test(t) && /Step\d+-Invalid/i.test(t);
  return { text: t, code, step, path, party, generic };
};

/** Which buttons fit a reason about this part of the document. */
export const actionsFor = (invoice, { party, topic }) => {
  const selfBilled = ["11", "12", "13", "14"].includes(clean(invoice.type_code));
  // On a self-billed document the client is the supplier and the company the buyer.
  const isClient = party === "customer" ? !selfBilled : party === "supplier" ? selfBilled : false;
  const isCompany = party === "company" || (party === "customer" && selfBilled) || (party === "supplier" && !selfBilled);
  const who = selfBilled ? "supplier" : "buyer";
  const out = [];
  if (isClient && invoice.client_id) {
    if (topic === "tin") out.push({ type: "action", action: "verify_tin", clientId: invoice.client_id, label: `Check ${who} TIN now` });
    out.push({ type: "client", clientId: invoice.client_id, label: `Edit ${who}` });
  } else if (isCompany) {
    out.push({ type: "open", route: "/profile", label: "Open company profile" });
  } else if (topic === "reference" && invoice.original_invoice_id) {
    out.push({ type: "open", route: `/invoices/${invoice.original_invoice_id}`, label: "Open the original invoice" });
  }
  return out;
};

const stepHint = (step) => (STEPS.find(([re]) => re.test(step || "")) || [])[1] || null;

/** Explanations from the table alone (no LLM): { explained, unknown }. */
export const explainFromGuide = (invoice, reasons = []) => {
  const parsed = reasons.map(parseReason).filter((r) => r.text);
  const specificSteps = new Set(parsed.filter((r) => !r.generic && r.step).map((r) => r.step.replace(/-Invalid.*/i, "").replace(/-.*/, "")));
  const explained = [];
  const unknown = [];
  for (const r of parsed) {
    // A step headline is skipped when a precise reason from the same step follows.
    if (r.generic && r.step && specificSteps.has(r.step.replace(/-.*/, ""))) continue;
    const g = r.code && GUIDE[r.code];
    if (g) {
      const party = g.party === "any" ? r.party || "customer" : g.party;
      explained.push({ reason: r.text, code: r.code, title: g.title, what: g.what, fix: g.fix, source: "lhdn-guide",
        actions: actionsFor(invoice, { party, topic: g.topic }) });
    } else {
      unknown.push(r);
    }
  }
  return { explained, unknown };
};

const cacheKey = (text) => crypto.createHash("sha256").update(clean(text)).digest("hex");

/**
 * Explanations for a rejected document: the table first, then the LLM (cached)
 * for reasons the table does not know, then the validator step as a fallback.
 * `deps.explain` replaces the ai-service call in tests.
 */
export const explainRejection = async (invoice, reasons = [], deps = {}) => {
  const explain = deps.explain || explainErrors;
  const { explained, unknown } = explainFromGuide(invoice, reasons);
  if (!unknown.length) return explained;

  const keys = unknown.map((r) => cacheKey(r.text));
  const cached = new Map();
  try {
    const { rows } = await pool.query(`SELECT key, explanation FROM lhdn_error_explanations WHERE key = ANY($1)`, [keys]);
    rows.forEach((row) => cached.set(row.key, row.explanation));
  } catch { /* cache unavailable: ask again */ }

  const ask = unknown.filter((r, i) => !cached.has(keys[i]));
  let answers = [];
  if (ask.length) {
    try {
      const reply = await explain({
        errors: ask.map((r, i) => ({ id: i, text: r.text.slice(0, 600), path: r.path })),
        documentType: clean(invoice.type_code) || "01",
      });
      answers = reply?.items || [];
    } catch { /* LLM off or unreachable: fall back below */ }
    for (const a of answers) {
      const r = ask[Number(a?.id)];
      if (!r || !clean(a.what)) continue;
      const exp = { title: clean(a.title).slice(0, 80) || "What LHDN means", what: clean(a.what).slice(0, 600),
        fix: (Array.isArray(a.fix) ? a.fix : []).map(clean).filter(Boolean).slice(0, 4) };
      cached.set(cacheKey(r.text), exp);
      pool.query(
        `INSERT INTO lhdn_error_explanations (key, explanation) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING`,
        [cacheKey(r.text), JSON.stringify(exp)],
      ).catch(() => {});
    }
  }

  for (const r of unknown) {
    const exp = cached.get(cacheKey(r.text));
    const topic = /tin|taxpayer/i.test(r.text) ? "tin" : "other";
    if (exp) {
      explained.push({ reason: r.text, code: r.code, title: exp.title, what: exp.what, fix: exp.fix, source: "ai",
        actions: actionsFor(invoice, { party: r.party, topic }) });
    } else {
      const hint = stepHint(r.step || r.text);
      if (hint && !r.generic) {
        explained.push({ reason: r.text, code: r.code, title: "What LHDN checked", what: hint, fix: [], source: "lhdn-step",
          actions: actionsFor(invoice, { party: r.party, topic }) });
      }
    }
  }
  return explained;
};
