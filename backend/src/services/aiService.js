/**
 * Client for the Python ai-service (ai-service/app/main.py).
 *
 * The ai-service is stateless: it takes document bytes and returns a scored
 * extraction. This module owns the translation from that extraction into the
 * shape the invoice form understands, so the frontend never has to know the
 * ai-service's field names.
 */

const AI_SERVICE_URL = (process.env.AI_SERVICE_URL || 'http://localhost:8001').replace(/\/+$/, '');

// The first request after the ai-service starts loads the OCR models, which
// can take a while on a cold CPU; later requests are a few seconds.
const AI_TIMEOUT_MS = Number(process.env.AI_SERVICE_TIMEOUT_MS || 120000);

export const ALLOWED_RECEIPT_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
export const MAX_RECEIPT_BYTES = 10 * 1024 * 1024;

/** Error carrying the HTTP status the controller should answer with. */
export class AiServiceError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const fileForm = (buffer, mimeType, fileName) => {
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: mimeType }), fileName);
  return form;
};

/**
 * Calls one ai-service endpoint and returns the fetch Response once it is
 * known to be OK. Network failures, timeouts and ai-service errors all
 * become AiServiceError with the status the backend should answer with.
 *
 * @param {string} path     ai-service path, e.g. "/extract" or "/learning/stats"
 * @param {object} options  { method, form, json, query, timeoutMs }
 */
/**
 * The secret the ai-service checks on every call (its AI_SERVICE_TOKEN).
 * Deployed, the ai-service has a public address, and only this backend may
 * use it. Unset locally: nothing is sent and nothing is checked.
 */
export const aiHeaders = (env = process.env) =>
  env.AI_SERVICE_TOKEN ? { 'X-AI-Token': env.AI_SERVICE_TOKEN } : {};

const callAi = async (path, { method = 'GET', form, json, query, timeoutMs = AI_TIMEOUT_MS } = {}) => {
  const qs = query ? `?${new URLSearchParams(query)}` : '';
  const init = { method, signal: AbortSignal.timeout(timeoutMs), headers: { ...aiHeaders() } };
  if (form) init.body = form;
  if (json !== undefined) {
    init.body = JSON.stringify(json);
    init.headers['Content-Type'] = 'application/json';
  }

  let res;
  try {
    res = await fetch(`${AI_SERVICE_URL}${path}${qs}`, init);
  } catch (err) {
    if (err.name === 'TimeoutError') {
      throw new AiServiceError(504, 'The AI service took too long to answer. Try again, or fill in the details yourself.');
    }
    // The address is for the log, not the user.
    console.warn(`AI service unreachable at ${AI_SERVICE_URL}: ${err.message}`);
    throw new AiServiceError(503, 'The AI service is not available right now. You can fill in the details yourself, or try again in a few minutes.');
  }

  if (!res.ok) {
    let detail = '';
    try { detail = (await res.json()).detail || ''; } catch { /* non-JSON error body */ }
    if (typeof detail !== 'string') detail = JSON.stringify(detail);
    // 4xx answers are about what the caller sent and are worth passing through.
    const status = [400, 413, 415, 422].includes(res.status) ? res.status : 502;
    if (status === 502) console.warn(`AI service ${path} answered ${res.status}: ${detail}`);
    throw new AiServiceError(status, status === 502
      ? 'The AI service could not finish this request. Try again, or fill in the details yourself.'
      : detail || `The AI service could not use this file (${res.status}).`);
  }
  return res;
};

/**
 * Sends a receipt to POST /extract and returns the raw ai-service response.
 *
 * @param {Buffer} buffer    file bytes
 * @param {string} mimeType  one of ALLOWED_RECEIPT_TYPES
 * @param {string} fileName  original name, only used for the multipart part
 * @param {object} options   { force } — read the photo even if the quality gate rejects it
 *                           { page }  — also return the page picture with every word's box
 *                                       and the words each value was read from (the review
 *                                       screen draws them and lets the user point to correct)
 *                           { llm }   — 'off' | 'ollama' | 'gemini': the LLM for this read
 *                                       (the switch on the upload page); left out = the
 *                                       ai-service's own default
 */
export const LLM_CHOICES = ['off', 'ollama', 'gemini'];

export const extractReceipt = async (buffer, mimeType, fileName = 'receipt', { force = false, page = false, llm = null } = {}) => {
  const query = {};
  if (force) query.force = 'true';
  if (page) query.page = 'true';
  if (llm && LLM_CHOICES.includes(llm)) query.llm = llm;
  const res = await callAi('/extract', {
    method: 'POST',
    form: fileForm(buffer, mimeType, fileName),
    query: Object.keys(query).length ? query : undefined,
  });
  return res.json();
};

// ── Other ai-service endpoints ──────────────────────────────────────────────

/** GET /llm/options: which LLMs the upload page may offer, and why not. */
export const getLlmOptions = async () => (await callAi('/llm/options', { timeoutMs: 10000 })).json();

/**
 * What the review step shows about the LLM for this read: which one was
 * chosen, whether it was asked, which fields it filled or replaced, and why
 * not when it was not. Only names and short reasons: no prompt, no answer.
 */
export const summariseLlm = (r) => {
  if (!r) return null;
  const names = (list) => (list || []).map((x) => (typeof x === 'string' ? x : x.field)).filter(Boolean);
  return {
    choice:   r.choice || null,
    used:     Boolean(r.used),
    provider: r.provider || null,
    model:    r.model || null,
    ms:       r.ms ?? null,
    filled:   names(r.filled),
    replaced: names(r.replaced),
    agreed:   names(r.agree),
    skipped:  r.skipped || null,
    error:    r.error || null,
  };
};

/** GET /health: classifier loaded, OCR engines available. */
export const getHealth = async () => (await callAi('/health', { timeoutMs: 10000 })).json();

/** POST /quality: blur / exposure / resolution score, no OCR (milliseconds). */
export const checkQuality = async (buffer, mimeType, fileName = 'receipt') =>
  (await callAi('/quality', { method: 'POST', form: fileForm(buffer, mimeType, fileName), timeoutMs: 30000 })).json();

/** POST /debug/annotate: PNG of the page with every extracted value boxed. */
export const annotateReceipt = async (buffer, mimeType, fileName = 'receipt') => {
  const res = await callAi('/debug/annotate', { method: 'POST', form: fileForm(buffer, mimeType, fileName) });
  return Buffer.from(await res.arrayBuffer());
};

/** POST /debug/compare: PNG of the original next to the preprocessed image. */
export const compareReceipt = async (buffer, mimeType, fileName = 'receipt') => {
  const res = await callAi('/debug/compare', { method: 'POST', form: fileForm(buffer, mimeType, fileName) });
  return Buffer.from(await res.arrayBuffer());
};

/**
 * POST /classify/batch: codes for all the item lines of one document. Lines the
 * classifier was unsure about are settled by the local LLM, in one call, from
 * a short list of codes (the ai-service's code_llm.py). The wait allows for a
 * local model: past it the ai-service keeps the classifier's codes itself.
 */
export const classifyItems = async ({ items, supplierName, context, useLlm = true } = {}) =>
  (await callAi('/classify/batch', {
    method: 'POST',
    json: {
      items: (items || []).map((it) => ({ description: String(it?.description ?? '') })),
      supplier_name: supplierName || null,
      context: context || null,
      use_llm: useLlm !== false,
    },
    timeoutMs: 90000,
  })).json();

/** POST /classify: LHDN classification code suggestion for one item description. */
export const classifyItem = async ({ description, supplierName, context } = {}) =>
  (await callAi('/classify', {
    method: 'POST',
    json: { description: description || '', supplier_name: supplierName || null, context: context || null },
    timeoutMs: 30000,
  })).json();

/**
 * POST /similar: ranks candidate texts from the company's records by
 * similarity to a query (past items for a typed description, or clients for
 * a name). Short timeout: it runs while the user types.
 */
export const similarTexts = async ({ query, candidates, kind = 'item', topK = 8 } = {}) =>
  (await callAi('/similar', {
    method: 'POST',
    json: { query: String(query ?? ''), candidates: candidates || [], kind, top_k: topK },
    timeoutMs: 4000,
  })).json();

/**
 * POST /explain: plain-language explanations of LHDN rejection reasons the
 * backend's own table does not cover, from the ai-service's LLM. Only the
 * error text and the field path are sent, never the invoice itself.
 * Answers { items: [{ id, title, what, fix: [] }], llm: {...report} }.
 */
export const explainErrors = async ({ errors, documentType } = {}) =>
  (await callAi('/explain', {
    method: 'POST',
    json: { errors: errors || [], document_type: documentType || null },
    timeoutMs: 60000,
  })).json();

/** POST /corrections: teach the ai-service what the user changed. */
export const sendCorrections = async (payload) =>
  (await callAi('/corrections', { method: 'POST', json: payload, timeoutMs: 30000 })).json();

/** GET /learning/stats */
export const getLearningStats = async () => (await callAi('/learning/stats', { timeoutMs: 30000 })).json();

/** GET /corrections/export: CSV text of every corrected line. */
export const exportCorrections = async () => (await callAi('/corrections/export', { timeoutMs: 30000 })).text();

/** POST /retrain: starts a background retrain on the ai-service. */
export const startRetrain = async () => (await callAi('/retrain', { method: 'POST', timeoutMs: 30000 })).json();

/** GET /retrain/status */
export const getRetrainStatus = async () => (await callAi('/retrain/status', { timeoutMs: 30000 })).json();

// ── Extraction → invoice draft ──────────────────────────────────────────────

// The values the review screen lists, in its order. Each can be corrected by
// typing or by pointing at the words on the receipt.
const REVIEW_FIELDS = [
  ['supplier_name',    'Supplier name'],
  ['tin',              'Supplier TIN'],
  ['registration_no',  'Supplier registration no.'],
  ['sst',              'Supplier SST no.'],
  ['supplier_phone',   'Supplier phone'],
  ['supplier_address', 'Supplier address'],
  ['buyer_name',       'Buyer name'],
  ['buyer_phone',      'Buyer phone'],
  ['buyer_address',    'Buyer address'],
  // The customer's numbers, read from its "Bill to" block (B2B invoices print them).
  ['buyer_tin',        'Buyer TIN'],
  ['buyer_registration_no', 'Buyer registration no.'],
  ['buyer_sst',        'Buyer SST no.'],
  ['shipping_name',    'Ship to'],
  ['shipping_address', 'Shipping address'],
  ['invoice_number',   'Receipt / invoice no.'],
  ['issue_date',       'Date'],
  ['currency',         'Currency'],
  // An LHDN payment-mode code ("03" = bank transfer); the screen shows its name.
  ['payment_mode',     'Payment method'],
  // The amounts: the ai-service boxes each where it was printed, so they can
  // be checked and pointed at like the rest. A corrected tax rate is applied
  // to the item lines at Continue.
  ['subtotal',         'Subtotal'],
  // Invoice-level amounts: most receipts print none of them.
  ['discount_amount',  'Discount'],
  ['charge_amount',    'Service charge'],
  ['rounding_amount',  'Rounding'],
  ['tax_rate',         'Tax rate (%)'],
  ['total_tax_amount', 'Tax amount'],
  ['total_payable',    'Total payable'],
];

/** An address split into what the client and shipping forms hold (ai-service `addresses`). */
const addressParts = (a) => {
  if (!a || !Array.isArray(a.lines) || !a.lines.length) return null;
  // Street lines: everything but the postcode / city / state / country part.
  const tail = [a.postcode, a.city, a.state].filter(Boolean).map((s) => String(s).toLowerCase());
  const street = a.lines.filter((l) => {
    const t = String(l).toLowerCase();
    return !tail.some((p) => t.includes(p)) && !(a.country && t === String(a.country).toLowerCase());
  });
  return {
    line1: street[0] || a.lines[0] || '',
    line2: street[1] || '',
    line3: street.slice(2).join(', '),
    postcode: a.postcode || '',
    city: a.city || '',
    stateCode: a.state_code || '',
    // "postcode" when the state was not printed but worked out from the postcode: ask the user.
    stateFrom: a.state_from || null,
    countryCode: a.country_code || '',
  };
};

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** A charge's printed label, tidied for the invoice: no currency, no "@", at most 100 characters. */
const chargeName = (label) => {
  const t = String(label || '').split(';')[0]
    .replace(/@\s*/g, ' ').replace(/\b(RM|MYR)\b\.?/gi, ' ').replace(/[:=]+/g, ' ')
    .replace(/\s+/g, ' ').trim();
  return t ? t.slice(0, 100) : null;
};

const round2 = (n) => Math.round(n * 100) / 100;

/**
 * Maps the ai-service response onto the field names used by the Angular
 * invoice form (invoice-create.component.ts) and POST /api/invoices.
 */
export const toInvoiceDraft = (ai) => {
  const fields = ai.fields || {};
  const value = (key) => fields[key]?.value ?? null;
  const summary = ai.summary || {};
  const taxInclusive = !!summary.tax_inclusive;

  const page = ai.page || null;
  const items = (ai.items || []).map((it, i) => {
    const rate = it.tax_rate ?? 0;
    return {
      itemName:    it.description,
      classifCode: it.classification_code || null,
      uom:         it.unit_code || 'C62',
      quantity:    num(it.quantity) || 1,
      unitPrice:   round2(num(it.unit_price)),
      discount:    round2(num(it.discount_amount)),
      taxType:     it.tax_type_code || '06',
      taxPercent:  num(rate),
      // Shown next to the line so the user knows which ones to double-check.
      confidence:               Math.round(num(it.confidence)),
      classificationConfidence: Math.round(num(it.classification_confidence)),
      classificationAlternatives: (it.classification_alternatives || []).map((a) => a.code).filter(Boolean),
      classificationReason:     it.classification_reason || null,
      extractedDescription:     it.description,
      extractedCode:            it.classification_code || null,
      // Word ids per part ({description, quantity, unit_price, …}) on page.words.
      words:                    page?.item_words?.[i] || null,
    };
  });

  const review = REVIEW_FIELDS.map(([key, label]) => {
    const f = fields[key] || {};
    const v = f.value ?? '';
    const candidates = [...new Set([v, ...(f.candidates || [])].filter(Boolean))];
    return {
      key, label, value: v, confidence: Math.round(num(f.confidence)), options: candidates,
      source: f.source || null,
      // What the ai-service read, kept so the corrections sent on save can
      // tell "the user changed this" from "the user confirmed this".
      extracted: f.value ?? null,
      // The words it was read from (ids into page.words): drawn on the receipt.
      words: page?.field_words?.[key] || [],
    };
  });
  const addresses = ai.addresses || {};

  return {
    // false when the quality gate turned the photo away before reading it;
    // the user can retake it or ask for it to be read anyway (force).
    accepted:  ai.accepted !== false,
    quality:   ai.quality || null,
    readiness: ai.readiness || null,
    draft: {
      // The receipt's own number is the supplier's reference, not ours: our
      // invoice number stays on the company's sequence.
      referenceNo:     value('invoice_number'),
      issueDate:       value('issue_date'),
      issueTime:       value('issue_time'),
      currency:        value('currency') || 'MYR',
      paymentMode:     value('payment_mode'),
      taxOption:       taxInclusive ? 'inclusive' : 'exclusive',
      discountAmount:  summary.discount_amount ? round2(summary.discount_amount) : 0,
      chargeAmount:    summary.charge_amount ? round2(summary.charge_amount) : 0,
      // What the charge is, as printed ("Service Charge@10% RM" -> "Service Charge 10%").
      chargeReason:    summary.charge_amount ? chargeName(summary.charge_label) : null,
      roundingEnabled: !!summary.rounding_amount,
      items,
      // "Ship to" block, when the document prints one.
      shipping: (value('shipping_name') || value('shipping_address')) ? {
        name: value('shipping_name'),
        address: addressParts(addresses.shipping),
      } : null,
    },
    parties: {
      supplierName:  value('supplier_name'),
      supplierTin:   value('tin'),
      supplierRegNo: value('registration_no'),
      supplierSst:   value('sst'),
      supplierPhone: value('supplier_phone'),
      supplierAddress: addressParts(addresses.supplier),
      buyerName:     value('buyer_name'),
      buyerPhone:    value('buyer_phone'),
      buyerTin:      value('buyer_tin'),
      buyerRegNo:    value('buyer_registration_no'),
      buyerSst:      value('buyer_sst'),
      buyerAddress:  addressParts(addresses.buyer),
    },
    totals: {
      subtotal:          summary.subtotal ?? null,
      totalTaxAmount:    summary.total_tax_amount ?? null,
      roundingAmount:    summary.rounding_amount ?? 0,
      totalPayable:      summary.total_payable ?? null,
    },
    context:            ai.context || {},
    documentCodeHint:   ai.document_code_hint || null,
    // Send back with the corrections: the ai-service learns this LAYOUT from it.
    extractionId:       ai.extraction_id || null,
    // The page the words were read from, for the review screen (only when
    // extractReceipt was asked for it). Word i = [text, x0, y0, x1, y1] in page
    // units; multiply by imageScale for image pixels.
    page: page ? {
      image:      page.image,
      imageScale: page.image_scale || 1,
      width:      page.width,
      height:     page.height,
      words:      page.words || [],
    } : null,
    review,
    llm:                summariseLlm(ai.llm),
    needsReview:        ai.needs_review || [],
    checks:             ai.checks || [],
    unparsedItems:      ai.unparsed_items || [],
    ocr: {
      engine:         ai.engine,
      source:         ai.source,
      meanConfidence: ai.ocr?.mean_confidence ?? null,
      timingsMs:      ai.timings_ms || {},
    },
  };
};

/**
 * Maps an /extract result onto one consolidated-batch row. A consolidated
 * e-Invoice line is a receipt, not its products, so only the receipt number,
 * date, amount before tax and the tax are kept (Specific Guideline §3.6.3).
 */
export const toConsolidationRow = (ai) => {
  const fields = ai.fields || {};
  const value = (key) => fields[key]?.value ?? null;
  const conf = (key) => Math.round(num(fields[key]?.confidence));
  const summary = ai.summary || {};

  // The tax line that actually carried money wins over a 0.00 line above it.
  const taxLines = summary.tax_lines || [];
  const charged = taxLines.find((t) => num(t.amount) > 0) || taxLines[0] || null;
  const tax = round2(num(summary.total_tax_amount ?? charged?.amount));
  const rate = num(charged?.rate ?? value('tax_rate'));

  let excl = summary.total_excluding_tax ?? value('total_excluding_tax');
  if (excl == null && summary.total_payable != null) {
    excl = num(summary.total_payable) - tax - num(summary.rounding_amount);
  }
  const date = value('issue_date');

  return {
    accepted: ai.accepted !== false,
    quality: ai.quality || null,
    row: {
      entryDate: /^\d{4}-\d{2}-\d{2}$/.test(date || '') ? date : null,
      refFrom: value('invoice_number') || '',
      refTo: null,
      amountExcl: excl == null ? null : round2(num(excl)),
      taxType: tax > 0 ? charged?.type_code || '01' : '06',
      taxRate: tax > 0 ? rate : 0,
      taxAmount: tax,
      source: 'photo',
    },
    confidence: {
      refFrom: conf('invoice_number'),
      entryDate: conf('issue_date'),
      amountExcl: conf('total_excluding_tax'),
      // No tax line printed: 0 is the reading, as sure as the totals around it
      // (the field itself is empty, so its own score is 0).
      taxAmount: conf('total_tax_amount') || (taxLines.length ? 0 : Math.round(num(summary.confidence?.total_tax_amount))),
    },
    supplierName: value('supplier_name'),
    totalPayable: summary.total_payable ?? null,
  };
};
