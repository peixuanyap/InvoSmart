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

/**
 * Sends a receipt to POST /extract and returns the raw ai-service response.
 *
 * @param {Buffer} buffer    file bytes
 * @param {string} mimeType  one of ALLOWED_RECEIPT_TYPES
 * @param {string} fileName  original name, only used for the multipart part
 */
export const extractReceipt = async (buffer, mimeType, fileName = 'receipt') => {
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: mimeType }), fileName);

  let res;
  try {
    res = await fetch(`${AI_SERVICE_URL}/extract`, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(AI_TIMEOUT_MS),
    });
  } catch (err) {
    if (err.name === 'TimeoutError') {
      throw new AiServiceError(504, 'Receipt reading timed out. Please try again.');
    }
    throw new AiServiceError(503, `Receipt reading service is unavailable (${AI_SERVICE_URL}).`);
  }

  if (!res.ok) {
    let detail = '';
    try { detail = (await res.json()).detail || ''; } catch { /* non-JSON error body */ }
    // 413 / 415 are the caller's fault and worth passing through as-is.
    const status = [400, 413, 415].includes(res.status) ? res.status : 502;
    throw new AiServiceError(status, detail || `Receipt reading failed (${res.status}).`);
  }
  return res.json();
};

// ── Extraction → invoice draft ──────────────────────────────────────────────

const REVIEW_FIELDS = [
  ['supplier_name',  'Supplier name'],
  ['tin',            'Supplier TIN'],
  ['registration_no','Supplier registration no.'],
  ['sst',            'Supplier SST no.'],
  ['buyer_name',     'Buyer name'],
  ['invoice_number', 'Receipt / invoice no.'],
  ['issue_date',     'Date'],
  ['currency',       'Currency'],
  ['total_payable',  'Total payable'],
];

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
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

  const items = (ai.items || []).map((it) => {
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
    };
  });

  const review = REVIEW_FIELDS.map(([key, label]) => {
    const f = fields[key] || {};
    const v = f.value ?? '';
    const candidates = [...new Set([v, ...(f.candidates || [])].filter(Boolean))];
    return { key, label, value: v, confidence: Math.round(num(f.confidence)), options: candidates };
  });

  return {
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
      roundingEnabled: !!summary.rounding_amount,
      items,
    },
    parties: {
      supplierName:  value('supplier_name'),
      supplierTin:   value('tin'),
      supplierRegNo: value('registration_no'),
      supplierSst:   value('sst'),
      supplierPhone: value('supplier_phone'),
      buyerName:     value('buyer_name'),
    },
    totals: {
      subtotal:          summary.subtotal ?? null,
      totalTaxAmount:    summary.total_tax_amount ?? null,
      roundingAmount:    summary.rounding_amount ?? 0,
      totalPayable:      summary.total_payable ?? null,
    },
    context:            ai.context || {},
    documentCodeHint:   ai.document_code_hint || null,
    review,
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
