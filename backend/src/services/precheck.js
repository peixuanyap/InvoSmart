// backend/src/services/precheck.js
// ─────────────────────────────────────────────────────────────────────────────
// Pre-submission check: everything worth telling the user about a document
// before it goes for approval or to LHDN, each with a suggested fix where one
// can be worked out.
//
// Findings come from three kinds of source, and each finding says which:
//
//   rule  – LHDN's published rules (lhdnValidation.js) and situation-aware
//           rules added here: tax type against rate, SST registration,
//           general TINs for foreign parties, Bank Negara's exchange rate,
//           the 72-hour issue-date limit.
//   ml    – learned from data: the item classifier (ai-service) disagreeing
//           with the chosen classification code, and statistical outliers
//           against the company's own past invoices (unit price, quantity).
//   data  – the company's own records: possible duplicate documents.
//
// A finding:
//   { id, severity: 'error'|'warning'|'tip', source, title, message,
//     section, line?, confidence?, fix? }
// `id` is stable for the same problem on the same document, so a dismissal
// can be remembered. `fix` is what the UI offers as a button:
//   { type: 'form',   label, changes: [{ control, value }] }   change the form
//   { type: 'client', label, clientId }                        open the client
//   { type: 'action', label, action, clientId }                e.g. verify_tin
//   { type: 'open',   label, route }                           go somewhere
//
// Errors block sending; warnings and tips do not. The pure functions below
// take what they need as arguments so they can be unit tested without a
// database or the ai-service; runPrecheck() gathers the data and calls them.
// ─────────────────────────────────────────────────────────────────────────────

import pool from "../config/db.js";
import { loadInvoiceForUbl } from "./invoiceSubmission.js";
import { validateInvoiceForSubmission, GENERAL_TINS, RESERVED_TINS, generalTinFor } from "./lhdnValidation.js";
import { getMyrRate } from "./exchangeRateService.js";
import { classifyItems } from "./aiService.js";
import { issuedAt } from "./malaysiaTime.js";
import { deliveryIdentification } from "./ublBuilder.js";

const clean = (v) => String(v ?? "").trim();
const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const money = (n) => `RM ${num(n).toLocaleString("en-MY", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const plain = (n) => (Math.round(num(n) * 100) / 100).toLocaleString("en-MY", { maximumFractionDigits: 2 });
/** A DATE column comes back as a Date at 00:00 UTC of that day (config/db.js). */
const dayOf = (v) => (v instanceof Date ? (Number.isNaN(v.getTime()) ? "" : v.toISOString().slice(0, 10)) : clean(v).slice(0, 10));
const klToday = (now = new Date()) => now.toLocaleDateString("en-CA", { timeZone: "Asia/Kuala_Lumpur" });

export const SELF_BILLED_TYPES = new Set(["11", "12", "13", "14"]);
/** Sales tax (01) rates, and service tax (02) rates, under the SST Acts. */
export const SALES_TAX_RATES = new Set([5, 10]);
export const SERVICE_TAX_RATES = new Set([6, 8]);
/** How far an exchange rate may sit from Bank Negara's before it is questioned. */
export const RATE_TOLERANCE = 0.05;
/** The classifier must be at least this sure (0–100) to question a code. */
export const CLASSIFIER_MIN_CONFIDENCE = 70;
/** Past lines needed before an amount can be called unusual. */
export const MIN_HISTORY = 5;
/** Robust z-score beyond which a value is an outlier (Iglewicz & Hoaglin). */
export const OUTLIER_Z = 3.5;

const lineAt = (i) => `Line ${i + 1}`;
const taxOf = (line) => (Array.isArray(line?.tax_lines) && line.tax_lines[0]) || {};

/** Which part of the invoice form a validation field belongs to. */
export const sectionFor = (field) => {
  const f = clean(field);
  if (/^lines\[|^total_|^rounding|^allowance/.test(f)) return "items";
  if (/^client_|^shipping/.test(f)) return "billing";
  if (/^payment/.test(f)) return "payment";
  if (/^comp_/.test(f)) return "company";
  return "general";
};

const lineIndexOf = (field) => {
  const m = /^lines\[(\d+)\]/.exec(clean(field));
  return m ? Number(m[1]) : undefined;
};

// ── 1. LHDN rules (lhdnValidation.js), with fixes attached ──────────────────

/** Turns the validator's errors and warnings into findings. */
export const ruleFindings = (invoice, now = new Date()) => {
  const { errors, warnings } = validateInvoiceForSubmission(invoice);
  const selfBilled = SELF_BILLED_TYPES.has(clean(invoice.type_code));
  return [...errors, ...warnings].map((e, n) => {
    const section = sectionFor(e.field);
    const f = {
      id: `rule:${e.field}:${n}`,
      severity: e.severity === "error" ? "error" : "warning",
      source: "rule",
      title: e.severity === "error" ? "LHDN would reject this" : "Check this",
      message: e.message,
      section,
      ...(lineIndexOf(e.field) !== undefined ? { line: lineIndexOf(e.field) } : {}),
    };
    // Too old, or later than now (an earlier time kept with today's date):
    // today's date, saved, is issued at the current time.
    if (e.field === "issue_date" && /older than 72 hours|in the future/.test(e.message)) {
      f.fix = { type: "form", label: "Use the current date and time", changes: [{ control: "invoiceDate", value: klToday(now) }] };
    } else if (e.field === "client_tin" && invoice.client_id) {
      f.fix = { type: "action", label: `Check the ${selfBilled ? "supplier" : "buyer"}'s TIN with LHDN again`, action: "verify_tin", clientId: invoice.client_id };
    } else if (section === "billing" && /^client_/.test(e.field) && invoice.client_id) {
      f.fix = { type: "client", label: `Edit ${selfBilled ? "supplier" : "buyer"}`, clientId: invoice.client_id };
    } else if (section === "company") {
      f.fix = { type: "open", label: "Open company profile", route: "/profile" };
    }
    return f;
  });
};

// ── 2. Situation-aware rules ─────────────────────────────────────────────────

const registered = (sst) => {
  const s = clean(sst).toUpperCase();
  return Boolean(s) && s !== "NA" && s !== "N/A";
};

/**
 * Tax type against rate, SST registration, general TINs for foreign parties,
 * and the 72-hour issue-date limit before it is reached.
 */
export const smartRuleFindings = (invoice, now = new Date()) => {
  const out = [];
  const lines = invoice.lines || [];
  const typeCode = clean(invoice.type_code) || "01";
  const selfBilled = SELF_BILLED_TYPES.has(typeCode);

  // Tax type against rate. Sales tax is charged at 5% or 10% (some goods at
  // 0%), service tax at 6% or 8%. A "Sales Tax 6%" line is usually the wrong
  // rate rather than the wrong type, so the fix offers the choices instead of
  // guessing. Lines with the same problem are reported once, together.
  const groups = new Map();
  lines.forEach((line, i) => {
    const t = taxOf(line);
    const type = clean(t.tax_type_code);
    const rate = num(t.tax_percent);
    let kind = null;
    if (type === "01" && SERVICE_TAX_RATES.has(rate)) kind = "sales-at-service-rate";
    else if (type === "02" && SALES_TAX_RATES.has(rate)) kind = "service-at-sales-rate";
    else if ((type === "01" || type === "02") && rate === 0) kind = "zero-sst";
    if (!kind) return;
    const key = kind === "zero-sst" ? `${kind}:${type}` : `${kind}:${rate}`;
    if (!groups.has(key)) groups.set(key, { kind, type, rate, lines: [] });
    groups.get(key).lines.push(i);
  });

  const setLines = (idx, changes) => ({
    type: "form",
    changes: idx.flatMap((i) => changes.map(([field, value]) => ({ control: `items.${i}.${field}`, value }))),
  });
  const which = (idx) =>
    idx.length === 1
      ? `Line ${idx[0] + 1}`
      : `Lines ${idx.slice(0, -1).map((i) => i + 1).join(", ")} and ${idx[idx.length - 1] + 1}`;

  for (const [key, g] of groups) {
    const idx = g.lines;
    const all = idx.length > 1 ? " to all of them" : "";
    let finding;
    if (g.kind === "sales-at-service-rate") {
      finding = {
        severity: "warning",
        title: "Sales tax rate doesn't match",
        message: `${which(idx)}: Sales Tax (01) at ${g.rate}%. Sales tax is charged at 5% or 10% (some goods carry none); ${g.rate}% is a service tax rate. Choose what applies${all}.`,
        choices: [
          { label: "Sales Tax 10%", ...setLines(idx, [["taxType", "01"], ["taxPercent", 10]]) },
          { label: "Sales Tax 5%", ...setLines(idx, [["taxType", "01"], ["taxPercent", 5]]) },
          { label: `Service Tax ${g.rate}%`, ...setLines(idx, [["taxType", "02"]]) },
          // Exempt goods (e.g. fresh fruit): the form then asks for the reason.
          { label: "Exempt", ...setLines(idx, [["taxType", "E"], ["taxPercent", 0]]) },
        ],
      };
    } else if (g.kind === "service-at-sales-rate") {
      finding = {
        severity: "warning",
        title: "Service tax rate doesn't match",
        message: `${which(idx)}: Service Tax (02) at ${g.rate}%. Service tax is charged at 6% or 8%; ${g.rate}% is a sales tax rate. Choose what applies${all}.`,
        choices: [
          { label: "Service Tax 8%", ...setLines(idx, [["taxType", "02"], ["taxPercent", 8]]) },
          { label: "Service Tax 6%", ...setLines(idx, [["taxType", "02"], ["taxPercent", 6]]) },
          { label: `Sales Tax ${g.rate}%`, ...setLines(idx, [["taxType", "01"]]) },
        ],
      };
    } else {
      finding = {
        severity: "tip",
        title: "SST at 0%",
        message: `${which(idx)}: ${g.type === "01" ? "Sales" : "Service"} Tax at 0% charges nothing. If no tax applies, "Not Applicable" (06) says so clearly.`,
        choices: [
          { label: "Change to Not Applicable (06)", ...setLines(idx, [["taxType", "06"], ["taxPercent", 0]]) },
        ],
      };
    }
    out.push({
      id: `smart:${g.kind === "zero-sst" ? "zero-sst" : "tax-type"}:${key.split(":")[1]}`,
      source: "rule",
      section: "items",
      line: idx[0],
      lines: idx,
      ...finding,
      // The first choice also goes in `fix`, for anything that shows one.
      fix: finding.choices[0],
    });
  }

  // SST charged by a seller with no SST registration number. On a
  // self-billed document the seller is the client.
  const sellerSst = selfBilled ? invoice.client_sst : invoice.comp_sst;
  const charging = lines
    .map((l, i) => ({ i, t: taxOf(l) }))
    .filter(({ t }) => ["01", "02"].includes(clean(t.tax_type_code)) && num(t.tax_amount) > 0);
  if (charging.length && !registered(sellerSst)) {
    const which = charging.map(({ i }) => i + 1).join(", ");
    out.push({
      id: "smart:sst-unregistered", severity: "warning", source: "rule", section: selfBilled ? "billing" : "items",
      title: "SST charged without an SST number",
      message: selfBilled
        ? `This supplier has no SST registration number, but line${charging.length > 1 ? "s" : ""} ${which} charge${charging.length > 1 ? "" : "s"} SST. Add their SST number, or remove the tax.`
        : `Your company has no SST registration number in its profile, but line${charging.length > 1 ? "s" : ""} ${which} charge${charging.length > 1 ? "" : "s"} SST. Add the number in the company profile, or remove the tax.`,
      fix: {
        type: "form",
        label: "Remove the SST (Not Applicable)",
        changes: charging.flatMap(({ i }) => [
          { control: `items.${i}.taxType`, value: "06" },
          { control: `items.${i}.taxPercent`, value: 0 },
        ]),
      },
    });
  }

  // General TINs. A foreign party with no TIN of its own carries LHDN's
  // general TIN for its role: ...020 as a buyer, ...030 as a supplier.
  const country = clean(invoice.client_country).toUpperCase();
  const tin = clean(invoice.client_tin).toUpperCase();
  // Foreign categories get the right general TIN from the builder already;
  // this catches a foreign address on a client recorded as a local category.
  const foreignCategory = ["foreign_company", "foreign_individual"].includes(clean(invoice.client_category));
  if (country && country !== "MYS" && invoice.client_id && !foreignCategory) {
    const want = selfBilled ? GENERAL_TINS.FOREIGN_SUPPLIER : GENERAL_TINS.FOREIGN_BUYER;
    if (!tin || (RESERVED_TINS.has(tin) && tin !== want)) {
      out.push({
        id: "smart:foreign-tin", severity: "warning", source: "rule", section: "billing",
        title: "General TIN for a foreign party",
        message: `The ${selfBilled ? "supplier" : "buyer"} is outside Malaysia${tin ? ` but has the general TIN ${tin}` : " and has no TIN"}. ` +
          `If they have no Malaysian TIN, LHDN expects ${want} for a foreign ${selfBilled ? "supplier" : "buyer"}.`,
        fix: { type: "client", label: `Edit ${selfBilled ? "supplier" : "buyer"} (TIN ${want})`, clientId: invoice.client_id },
      });
    }
  } else if (country === "MYS" && tin && [GENERAL_TINS.FOREIGN_BUYER, GENERAL_TINS.FOREIGN_SUPPLIER].includes(tin)) {
    const fitting = generalTinFor(invoice.client_category, selfBilled);
    out.push({
      id: "smart:local-foreign-tin", severity: "warning", source: "rule", section: "billing",
      title: "Foreign general TIN on a Malaysian address",
      message: `${tin} is LHDN's general TIN for foreign parties, but this ${selfBilled ? "supplier" : "buyer"}'s address is in Malaysia. ` +
        (fitting ? `For this kind of party LHDN expects ${fitting}.` : "Use their own TIN."),
      fix: { type: "client", label: `Edit ${selfBilled ? "supplier" : "buyer"}`, clientId: invoice.client_id },
    });
  }

  // The 72-hour issue-date limit, before it is reached (after it, the LHDN
  // rule above already reports it as an error).
  const notSent = ["draft", "pending", "approved", "rejected"].includes(clean(invoice.status) || "draft");
  const issued = issuedAt(invoice.issue_date, invoice.issue_time);
  if (notSent && issued && !Number.isNaN(issued.getTime())) {
    const age = (now.getTime() - issued.getTime()) / 36e5;
    if (age > 48 && age <= 72) {
      const left = Math.max(1, Math.floor(72 - age));
      out.push({
        id: "smart:issue-date-ageing", severity: "warning", source: "rule", section: "general",
        title: "Issue date close to LHDN's limit",
        message: `LHDN only accepts a document within 72 hours of its issue date. About ${left} hour${left === 1 ? "" : "s"} left; ` +
          "if it will not be submitted by then, change the issue date to today.",
        fix: { type: "form", label: "Use the current date and time", changes: [{ control: "invoiceDate", value: klToday(now) }] },
      });
    }
  }

  // A shipping recipient with neither a TIN nor an IC/passport number cannot
  // be sent to LHDN, so the e-Invoice goes without the delivery details.
  const ship = invoice.shipping;
  if (ship && (clean(ship.recipient_name) || clean(ship.add_line1)) && !deliveryIdentification(ship).PartyIdentification) {
    const who = clean(ship.recipient_name) || "The shipping recipient";
    out.push({
      id: "smart:ship-recipient-unsent", severity: "tip", source: "rule", section: "billing",
      title: "Shipping recipient not sent to LHDN",
      message: `${who} has no TIN or IC number, so LHDN gets this e-Invoice without the delivery details (your PDF still shows them). ` +
        "Add the recipient's IC number, or TIN, to include them.",
    });
  }

  return out;
};

/** The document's exchange rate against Bank Negara's for the same currency. */
export const exchangeRateFinding = (invoice, bnm) => {
  const cur = clean(invoice.currency_code).toUpperCase();
  if (!cur || cur === "MYR" || !bnm?.rate) return null;
  const rate = num(invoice.currency_exchange_rate);
  const source = `Bank Negara's ${bnm.date ? `${bnm.date} ` : ""}rate is ${bnm.rate}`;
  if (!rate) {
    return {
      id: "smart:rate-missing", severity: "error", source: "rule", section: "general",
      title: "Exchange rate missing",
      message: `An invoice in ${cur} needs its exchange rate to MYR. ${source}.`,
      fix: { type: "form", label: `Use Bank Negara's rate (${bnm.rate})`, changes: [{ control: "exchangeRate", value: bnm.rate }] },
    };
  }
  const off = Math.abs(rate - bnm.rate) / bnm.rate;
  if (off <= RATE_TOLERANCE) return null;
  return {
    id: "smart:rate-off", severity: "warning", source: "rule", section: "general",
    title: "Exchange rate far from Bank Negara's",
    message: `The rate ${rate} is ${Math.round(off * 100)}% away from Bank Negara's. ${source}. ` +
      "A bank or other accepted source may differ a little, but this much may be a typing mistake.",
    fix: { type: "form", label: `Use Bank Negara's rate (${bnm.rate})`, changes: [{ control: "exchangeRate", value: bnm.rate }] },
  };
};

// ── 3. The item classifier (ai-service) ─────────────────────────────────────

/**
 * Lines whose chosen classification code the classifier confidently
 * disagrees with. `predictions` is /classify/batch's items, in line order.
 */
export const classifierFindings = (invoice, predictions = []) => {
  const out = [];
  if (invoice.is_consolidated) return out;          // consolidated lines are always 004
  (invoice.lines || []).forEach((line, i) => {
    const p = predictions[i];
    const chosen = clean(line.classification_code);
    if (!p?.code || !chosen || p.code === chosen) return;
    if (num(p.confidence) < CLASSIFIER_MIN_CONFIDENCE || p.source === "default") return;
    // 004 belongs to consolidated documents only, never a suggestion here.
    if (p.code === "004") return;
    const conf = Math.round(num(p.confidence));
    out.push({
      id: `ml:classification:${i}:${p.code}`, severity: "tip", source: "ml", section: "items", line: i, confidence: conf,
      title: "Classification code",
      message: `${lineAt(i)} "${clean(line.description).slice(0, 60)}": the AI suggests ${p.code}${p.description ? ` (${p.description})` : ""}, ` +
        `${conf}% sure. You chose ${chosen}.`,
      fix: { type: "form", label: `Use ${p.code}`, changes: [{ control: `items.${i}.classifCode`, value: p.code }] },
    });
  });
  return out;
};

// ── 4. Unusual amounts against the company's own history ───────────────────

/** Median and median absolute deviation. */
export const robustStats = (values) => {
  const xs = values.map(Number).filter(Number.isFinite).sort((a, b) => a - b);
  if (!xs.length) return null;
  const med = (a) => (a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2);
  const median = med(xs);
  const mad = med(xs.map((x) => Math.abs(x - median)).sort((a, b) => a - b));
  return { median, mad, min: xs[0], max: xs[xs.length - 1], n: xs.length };
};

/**
 * Is `x` an outlier among `values`? Modified z-score 0.6745·(x−median)/MAD
 * above OUTLIER_Z (Iglewicz & Hoaglin). When every past value is the same
 * (MAD = 0), more than 50% away from it counts instead.
 */
export const isOutlier = (x, stats) => {
  if (!stats || stats.n < MIN_HISTORY) return false;
  if (stats.mad === 0) return stats.median > 0 ? Math.abs(x - stats.median) / stats.median > 0.5 : x !== 0;
  return Math.abs((0.6745 * (x - stats.median)) / stats.mad) > OUTLIER_Z;
};

/**
 * Unit prices and quantities far from what the company usually charges for
 * the same item. `history[i]` holds past { unit_price, quantity } rows for
 * line i (similar description, same currency).
 */
export const unusualAmountFindings = (invoice, history = []) => {
  const out = [];
  (invoice.lines || []).forEach((line, i) => {
    const past = history[i] || [];
    const name = clean(line.description).slice(0, 60);
    const price = num(line.unit_price);
    const ps = robustStats(past.map((r) => r.unit_price));
    if (isOutlier(price, ps)) {
      out.push({
        id: `ml:unusual-price:${i}`, severity: "warning", source: "ml", section: "items", line: i,
        title: "Unusual unit price",
        message: `${lineAt(i)} "${name}": unit price ${money(price)} is unusual. Your last ${ps.n} invoices charged ` +
          `${money(ps.min)}–${money(ps.max)}, typically ${money(ps.median)}. Check for a typing mistake.`,
        fix: { type: "form", label: `Use the typical price (${money(ps.median)})`, changes: [{ control: `items.${i}.unitPrice`, value: Math.round(ps.median * 100) / 100 }] },
      });
    }
    const qty = num(line.quantity);
    const qs = robustStats(past.map((r) => r.quantity));
    if (qs && qty > qs.max && isOutlier(qty, qs)) {
      out.push({
        id: `ml:unusual-qty:${i}`, severity: "warning", source: "ml", section: "items", line: i,
        title: "Unusual quantity",
        message: `${lineAt(i)} "${name}": quantity ${plain(qty)} is much higher than usual (typically ${plain(qs.median)}, at most ${plain(qs.max)} before). Check for a typing mistake.`,
      });
    }
  });
  return out;
};

// ── 5. Possible duplicates ───────────────────────────────────────────────────

/**
 * `rows`: other documents with the same client, type and total, issued close
 * by (closest first). One finding names them all and opens the closest.
 */
export const duplicateFindings = (invoice, rows = []) => {
  if (!rows.length) return [];
  const [d, ...more] = rows.slice(0, 3);
  const party = SELF_BILLED_TYPES.has(clean(invoice.type_code)) ? "supplier" : "buyer";
  const names = more.length ? `${d.invoice_number} (${d.issue_date}, ${d.status}) and ${more.map((m) => m.invoice_number).join(", ")} have`
    : `${d.invoice_number} (${d.issue_date}, ${d.status}) has`;
  return [{
    id: `data:duplicate:${d.id}`, severity: "warning", source: "data", section: "general",
    title: more.length ? "Possible duplicates" : "Possible duplicate",
    message: `${names} the same ${party}, total (${clean(invoice.currency_code) || "MYR"} ${plain(invoice.total_payable_amount)}) ` +
      "and a close issue date. Make sure this is not the same sale entered twice.",
    fix: { type: "open", label: `Open ${d.invoice_number}`, route: `/invoices/${d.id}` },
  }];
};

// ── Gathering the data ───────────────────────────────────────────────────────

const findDuplicates = async (invoice, companyId) => {
  if (!invoice.client_id) return [];
  const { rows } = await pool.query(
    `SELECT id, invoice_number, status, to_char(issue_date, 'YYYY-MM-DD') AS issue_date
       FROM invoices
      WHERE company_id = $1 AND id <> $2 AND client_id = $3 AND type_code = $4
        AND status NOT IN ('cancelled', 'rejected')
        AND ABS(total_payable_amount - $5::numeric) < 0.005
        AND issue_date BETWEEN $6::date - 7 AND $6::date + 7
      ORDER BY ABS(issue_date - $6::date), id DESC
      LIMIT 3`,
    [companyId, invoice.id, invoice.client_id, clean(invoice.type_code) || "01",
      num(invoice.total_payable_amount), dayOf(invoice.issue_date) || klToday()],
  );
  return rows;
};

/** Past lines like each of this document's lines (trigram similarity). */
const lineHistory = async (invoice, companyId) =>
  Promise.all((invoice.lines || []).map(async (line) => {
    const desc = clean(line.description);
    if (desc.length < 3) return [];
    const { rows } = await pool.query(
      `SELECT l.unit_price, l.quantity
         FROM invoice_lines l
         JOIN invoices i ON i.id = l.invoice_id
        WHERE i.company_id = $1 AND i.id <> $2
          AND i.status IN ('approved', 'submitted', 'validated')
          AND COALESCE(i.currency_code, 'MYR') = $3
          AND similarity(lower(l.description), lower($4)) > 0.6
        ORDER BY i.issue_date DESC
        LIMIT 200`,
      [companyId, invoice.id, clean(invoice.currency_code) || "MYR", desc],
    );
    return rows;
  }));

const dismissedIds = async (invoiceId) => {
  const { rows } = await pool.query(
    `SELECT DISTINCT finding_id FROM precheck_feedback WHERE invoice_id = $1 AND action = 'dismissed'`,
    [invoiceId],
  );
  return new Set(rows.map((r) => r.finding_id));
};

const ORDER = { error: 0, warning: 1, tip: 2 };

/**
 * Runs every check on a saved document.
 * `deps` replaces the outside calls in tests: { rate(code), classify(args), now }.
 * @returns {Promise<null | { findings, summary, ai }>}
 */
export const runPrecheck = async (invoiceId, companyId, deps = {}) => {
  const invoice = await loadInvoiceForUbl(invoiceId, companyId);
  if (!invoice) return null;
  const now = deps.now || new Date();
  const rate = deps.rate || getMyrRate;
  const classify = deps.classify || classifyItems;

  const cur = clean(invoice.currency_code).toUpperCase();
  const [bnm, predictions, history, dupes, dismissed] = await Promise.all([
    cur && cur !== "MYR" ? rate(cur).catch(() => null) : null,
    (invoice.lines || []).length && !invoice.is_consolidated
      ? classify({
        items: invoice.lines.map((l) => ({ description: l.description })),
        supplierName: SELF_BILLED_TYPES.has(clean(invoice.type_code)) ? invoice.client_name : invoice.comp_name,
        useLlm: false,                                  // the check must be quick
      }).then((r) => r?.items || null).catch(() => null)
      : [],
    lineHistory(invoice, companyId).catch(() => []),
    findDuplicates(invoice, companyId).catch(() => []),
    dismissedIds(invoiceId).catch(() => new Set()),
  ]);

  let findings = [
    ...ruleFindings(invoice, now),
    ...smartRuleFindings(invoice, now),
    exchangeRateFinding(invoice, bnm),
    ...classifierFindings(invoice, predictions || []),
    ...unusualAmountFindings(invoice, history),
    ...duplicateFindings(invoice, dupes),
  ].filter(Boolean);

  // The LHDN rule for a missing rate is replaced by the one with Bank
  // Negara's rate attached, when there is one.
  if (findings.some((f) => f.id === "smart:rate-missing")) {
    findings = findings.filter((f) => !(f.source === "rule" && f.id.startsWith("rule:currency_exchange_rate")));
  }
  // Errors cannot be dismissed; warnings and tips can.
  findings = findings
    .map((f) => ({ ...f, dismissed: f.severity !== "error" && dismissed.has(f.id) }))
    .sort((a, b) => ORDER[a.severity] - ORDER[b.severity] || (a.line ?? -1) - (b.line ?? -1));

  const live = findings.filter((f) => !f.dismissed);
  return {
    invoiceId: invoice.id,
    status: invoice.status,
    checkedAt: now.toISOString(),
    findings,
    summary: {
      errors: live.filter((f) => f.severity === "error").length,
      warnings: live.filter((f) => f.severity === "warning").length,
      tips: live.filter((f) => f.severity === "tip").length,
      dismissed: findings.length - live.length,
    },
    ai: { classifier: predictions !== null, exchangeRate: cur && cur !== "MYR" ? Boolean(bnm) : null },
  };
};

/** Records that a user applied or dismissed a finding (for learning and reporting). */
export const recordFeedback = async ({ companyId, userId, invoiceId, findingId, source, action }) => {
  await pool.query(
    `INSERT INTO precheck_feedback (company_id, user_id, invoice_id, finding_id, kind, source, action)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [companyId, userId, invoiceId, clean(findingId).slice(0, 120),
      clean(findingId).split(":").slice(0, 2).join(":").slice(0, 60), clean(source).slice(0, 10) || null, action],
  );
};

/** How often each kind of finding is applied or dismissed, for the company. */
export const feedbackStats = async (companyId) => {
  const { rows } = await pool.query(
    `SELECT kind, source,
            COUNT(*) FILTER (WHERE action = 'applied')::int   AS applied,
            COUNT(*) FILTER (WHERE action = 'dismissed')::int AS dismissed
       FROM precheck_feedback WHERE company_id = $1
      GROUP BY kind, source ORDER BY kind`,
    [companyId],
  );
  return rows;
};
