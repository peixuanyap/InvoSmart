// backend/src/services/suggestions.js
// ─────────────────────────────────────────────────────────────────────────────
// Suggestions from the company's own past invoices, to save retyping.
//
//   lastClientDetails  what the last invoice to a client used: payment method,
//                      account, terms, currency, delivery address. A plain
//                      lookup; nothing is guessed.
//   suggestItems       past line items like the description being typed, with
//                      their unit, code, tax and price. Ranked by the
//                      ai-service (/similar: the classifier's TF-IDF features),
//                      falling back to character trigrams if it is down.
//   matchClients       existing clients a name/TIN/BRN refers to: exact TIN or
//                      registration number first (a database check), then
//                      similar names via the ai-service.
//
// What users pick or dismiss is recorded (suggestion_feedback) and feeds back:
// items picked more often rank higher, and each item remembers whether users
// prefer its last price or its usual (median) price. Both use smoothed counts
// (add-one / Laplace), so one pick does not swing the ranking.
//
// Users who may only see their own invoices (no "view history" permission)
// only get suggestions from their own invoices.
// ─────────────────────────────────────────────────────────────────────────────

import pool from "../config/db.js";
import { similarTexts } from "./aiService.js";

const clean = (v) => String(v ?? "").trim();
const keyOf = (s) => clean(s).toLowerCase().replace(/\s+/g, " ");
const SENT = ["pending", "approved", "submitted", "validated"];

/** Everyone sees the company's invoices except staff without "view history". */
export const seesAll = (user, perms) =>
  ["admin", "super_admin"].includes(user?.role) || perms?.can_view_history === true;

// ── Character trigram similarity, the fallback when the ai-service is down ──

const trigrams = (s) => {
  const t = `  ${keyOf(s).replace(/[^a-z0-9 ]/g, " ")} `;
  const out = new Set();
  for (let i = 0; i < t.length - 2; i++) out.add(t.slice(i, i + 3));
  return out;
};
export const trigramSimilarity = (a, b) => {
  const x = trigrams(a);
  const y = trigrams(b);
  if (!x.size || !y.size) return 0;
  let both = 0;
  for (const g of x) if (y.has(g)) both++;
  return both / (x.size + y.size - both);
};

/** A company name without its legal suffix and punctuation ("Public Bank Bhd." → "public bank"). */
export const normaliseName = (v) => clean(v).toLowerCase().replace(/&/g, " and ")
  .replace(/\b(sdn\.?\s*bhd\.?|sendirian\s+berhad|berhad|bhd\.?|plc|pte\.?\s*ltd\.?|ltd\.?|limited|inc\.?|corp\.?|corporation|co\.?|company|llp|plt|enterprise|ent\.?|trading)(?=\s|$|[^a-z])/g, " ")
  .replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();

/** Ranks candidates by similarity to `query`: the ai-service, else trigrams. */
const rankTexts = async (query, candidates, kind, deps = {}) => {
  const ask = deps.similar || similarTexts;
  try {
    const r = await ask({ query, candidates, kind, topK: 8 });
    if (Array.isArray(r?.matches)) return { scores: new Map(r.matches.map((m) => [m.index, m.score])), source: "ai", method: r.method };
  } catch { /* ai-service unavailable: rank here */ }
  const scores = new Map();
  const prep = kind === "name" ? normaliseName : (x) => x;
  candidates.forEach((c, i) => {
    const s = trigramSimilarity(prep(query), prep(c));
    if (s >= 0.25) scores.set(i, Math.round(s * 1000) / 1000);
  });
  return { scores, source: "text", method: "character trigrams" };
};

// ── Learning from picks ───────────────────────────────────────────────────

/** Smoothed share: (n + 1) / (total + 2). */
export const smoothed = (n, total) => (n + 1) / (total + 2);

/**
 * Ranking score: similarity, nudged up for items users pick often.
 * `picks` is how many times this item was picked from the suggestions.
 */
export const itemScore = (similarity, picks = 0) => similarity + 0.15 * (picks / (picks + 2));

/** Which price to fill for an item, from how often each was chosen. */
export const preferredPrice = (lastChosen = 0, usualChosen = 0) =>
  smoothed(usualChosen, lastChosen + usualChosen) > 0.5 ? "usual" : "last";

const pickCounts = async (companyId) => {
  const { rows } = await pool.query(
    `SELECT key,
            COUNT(*) FILTER (WHERE action = 'picked')::int AS picks,
            COUNT(*) FILTER (WHERE action = 'picked' AND choice = 'last')::int  AS last_chosen,
            COUNT(*) FILTER (WHERE action = 'picked' AND choice = 'usual')::int AS usual_chosen
       FROM suggestion_feedback
      WHERE company_id = $1 AND kind = 'item'
      GROUP BY key`,
    [companyId],
  );
  return new Map(rows.map((r) => [r.key, r]));
};

// ── Items ─────────────────────────────────────────────────────────────────

/** The company's past line items, one row per description (most used first). */
const itemHistory = async (companyId, { currency, onlyUserId }) => {
  const params = [companyId, SENT, clean(currency).toUpperCase() || "MYR"];
  let mine = "";
  if (onlyUserId) {
    params.push(onlyUserId);
    mine = `AND i.created_by = $${params.length}`;
  }
  const { rows } = await pool.query(
    `WITH lines AS (
       SELECT lower(regexp_replace(trim(l.description), '\\s+', ' ', 'g')) AS key,
              l.description, l.unit_price, l.unit_code, l.classification_code,
              t.tax_type_code, t.tax_percent, i.issue_date, i.id AS invoice_id, l.line_number
         FROM invoice_lines l
         JOIN invoices i ON i.id = l.invoice_id
         LEFT JOIN LATERAL (
           SELECT tax_type_code, tax_percent FROM invoice_tax_lines x
            WHERE x.invoice_line_id = l.id ORDER BY x.id LIMIT 1) t ON TRUE
        WHERE i.company_id = $1 AND i.status = ANY($2) AND i.consolidation_batch_id IS NULL
          AND COALESCE(i.currency_code, 'MYR') = $3
          AND i.type_code IN ('01', '11')
          AND i.issue_date > CURRENT_DATE - INTERVAL '2 years' ${mine}
     ), latest AS (
       SELECT DISTINCT ON (key) key, description, unit_price, unit_code, classification_code,
              tax_type_code, tax_percent, issue_date
         FROM lines ORDER BY key, issue_date DESC, invoice_id DESC, line_number
     )
     SELECT l.key, l.description, l.unit_code, l.classification_code, l.tax_type_code, l.tax_percent,
            l.unit_price AS last_price, to_char(l.issue_date, 'YYYY-MM-DD') AS last_used,
            s.uses, s.usual_price
       FROM latest l
       JOIN (SELECT key, COUNT(*)::int AS uses,
                    percentile_cont(0.5) WITHIN GROUP (ORDER BY unit_price) AS usual_price
               FROM lines GROUP BY key) s ON s.key = l.key
      ORDER BY s.uses DESC, l.issue_date DESC
      LIMIT 300`,
    params,
  );
  return rows;
};

/**
 * Past items like `query`, best first, each with what to fill in.
 * `deps.similar` replaces the ai-service call in tests.
 */
export const suggestItems = async ({ companyId, user, perms, query, currency }, deps = {}) => {
  const q = clean(query);
  if (q.length < 2) return { items: [], source: "none" };
  const history = await itemHistory(companyId, { currency, onlyUserId: seesAll(user, perms) ? null : user.id });
  if (!history.length) return { items: [], source: "none" };

  const [{ scores, source, method }, picks] = await Promise.all([
    rankTexts(q, history.map((h) => h.description), "item", deps),
    pickCounts(companyId).catch(() => new Map()),
  ]);
  // A word being typed ("consult" for "Consulting service") scores low as a
  // whole, but a past item whose words start with what was typed is clearly
  // meant: count it as a good match.
  const typed = q.toLowerCase();
  history.forEach((h, i) => {
    const words = String(h.description).toLowerCase().split(/\s+/);
    const hit = String(h.description).toLowerCase().startsWith(typed) || words.some((w) => w.startsWith(typed));
    if (hit) scores.set(i, Math.max(scores.get(i) || 0, 0.6));
  });
  const items = [...scores.entries()]
    .map(([i, sim]) => {
      const h = history[i];
      const p = picks.get(h.key) || {};
      return {
        key: h.key,
        description: h.description,
        uom: h.unit_code,
        classifCode: h.classification_code,
        taxType: h.tax_type_code,
        taxPercent: h.tax_percent === null ? null : Number(h.tax_percent),
        lastPrice: Number(h.last_price),
        usualPrice: Math.round(Number(h.usual_price) * 100) / 100,
        preferredPrice: preferredPrice(p.last_chosen || 0, p.usual_chosen || 0),
        uses: h.uses,
        lastUsed: h.last_used,
        similarity: sim,
        score: Math.round(itemScore(sim, p.picks || 0) * 1000) / 1000,
      };
    })
    .filter((it) => it.key !== keyOf(q) || it.similarity > 0)   // an exact match is still worth showing
    .sort((a, b) => b.score - a.score)
    .slice(0, 6);
  return { items, source, method };
};

// ── The last invoice to a client ──────────────────────────────────────────

export const lastClientDetails = async ({ companyId, user, perms, clientId, typeCode }) => {
  const params = [companyId, clientId, SENT, ["11", "12", "13", "14"].includes(clean(typeCode)) ? "11" : "01"];
  let mine = "";
  if (!seesAll(user, perms)) {
    params.push(user.id);
    mine = `AND i.created_by = $${params.length}`;
  }
  const { rows } = await pool.query(
    `SELECT i.id, i.invoice_number, to_char(i.issue_date, 'YYYY-MM-DD') AS issue_date, i.currency_code,
            p.payment_mode_code, p.payee_account_no, p.payment_terms_note,
            s.recipient_name, s.recipient_tin, s.recipient_brn, s.add_line1, s.add_line2, s.add_line3,
            s.city, s.state, s.postcode, s.country_code
       FROM invoices i
       LEFT JOIN LATERAL (SELECT * FROM invoice_payment WHERE invoice_id = i.id ORDER BY id LIMIT 1) p ON TRUE
       LEFT JOIN LATERAL (SELECT * FROM invoice_shipping WHERE invoice_id = i.id ORDER BY id LIMIT 1) s ON TRUE
      WHERE i.company_id = $1 AND i.client_id = $2 AND i.status = ANY($3) AND i.type_code = $4
        AND i.consolidation_batch_id IS NULL ${mine}
      ORDER BY i.issue_date DESC, i.id DESC
      LIMIT 1`,
    params,
  );
  const r = rows[0];
  if (!r) return null;
  const payment = r.payment_mode_code || r.payee_account_no || r.payment_terms_note
    ? { mode: r.payment_mode_code, payeeAccountNo: r.payee_account_no, termsNote: r.payment_terms_note }
    : null;
  const shipping = r.add_line1 || r.recipient_name
    ? { recipientName: r.recipient_name, recipientTin: r.recipient_tin, recipientBrn: r.recipient_brn,
      addLine1: r.add_line1, addLine2: r.add_line2, addLine3: r.add_line3,
      city: r.city, state: r.state, postcode: r.postcode, countryCode: r.country_code }
    : null;
  return { invoice: { id: r.id, number: r.invoice_number, issueDate: r.issue_date }, currency: r.currency_code, payment, shipping };
};

// ── Existing clients a name / TIN / BRN refers to ──────────────────────────

const ID_RE = /[^A-Z0-9]/g;
const normId = (v) => clean(v).toUpperCase().replace(ID_RE, "");

export const matchClients = async ({ companyId, name, tin, regNo, excludeId }, deps = {}) => {
  const { rows } = await pool.query(
    `SELECT id, name, tin, registration_no, category FROM clients
      WHERE company_id = $1 AND is_active = TRUE AND id <> $2
        AND COALESCE(category, '') <> 'general_public'`,
    [companyId, Number(excludeId) || 0],
  );
  const out = [];
  const t = normId(tin);
  if (t && !t.startsWith("EI0000")) {
    for (const c of rows) if (normId(c.tin) === t) out.push({ ...c, reason: "tin", score: 1 });
  }
  const b = normId(regNo);
  if (b && b !== "NA") {
    for (const c of rows) if (normId(c.registration_no) === b && !out.some((o) => o.id === c.id)) out.push({ ...c, reason: "brn", score: 1 });
  }
  const n = clean(name);
  if (n.length >= 3 && rows.length) {
    const { scores, source } = await rankTexts(n, rows.map((c) => c.name), "name", deps);
    for (const [i, s] of scores) {
      if (s < 0.6 || out.some((o) => o.id === rows[i].id)) continue;
      out.push({ ...rows[i], reason: "name", score: s, source });
    }
  }
  return out
    .sort((a, b2) => b2.score - a.score)
    .slice(0, 3)
    .map(({ id, name: nm, tin: tn, registration_no, reason, score, source }) =>
      ({ id, name: nm, tin: tn, registrationNo: registration_no, reason, score, source: source || "exact" }));
};

// ── Feedback ──────────────────────────────────────────────────────────────

export const recordSuggestionFeedback = ({ companyId, userId, kind, key, choice, action }) =>
  pool.query(
    `INSERT INTO suggestion_feedback (company_id, user_id, kind, key, choice, action) VALUES ($1, $2, $3, $4, $5, $6)`,
    [companyId, userId, kind, keyOf(key).slice(0, 200), clean(choice).slice(0, 20) || null, action],
  );

export const suggestionStats = async (companyId) => {
  const { rows } = await pool.query(
    `SELECT kind, choice,
            COUNT(*) FILTER (WHERE action = 'picked')::int    AS picked,
            COUNT(*) FILTER (WHERE action = 'dismissed')::int AS dismissed
       FROM suggestion_feedback WHERE company_id = $1
      GROUP BY kind, choice ORDER BY kind, choice`,
    [companyId],
  );
  return rows;
};
