import { Injectable, inject } from '@angular/core';
import { DocumentEvent } from '../einvoice/document-timeline';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';

export interface ApiResponse<T> {
  statusCode: number;
  message: string;
  data: T;
}

// ── Invoice list item (from GET /api/invoices) ──────────────────
export interface InvoiceListItem {
  id: number;
  invoice_number: string;
  type_code: string;
  status: string;
  lhdn_status: string | null;
  issue_date: string;
  issue_time?: string | null;
  currency_code: string;
  /** Ringgit per unit of currency_code (1 for MYR). */
  currency_exchange_rate?: string | number | null;
  total_payable_amount: number;
  total_tax_amount: number;
  is_self_billed: boolean;
  is_consolidated: boolean;
  lhdn_uuid: string | null;
  /** Set when the buyer asked MyInvois to reject it (the document stays valid until cancelled). */
  lhdn_rejection_requested_at?: string | null;
  validation_datetime?: string | null;
  created_at: string;
  updated_at: string;
  /** When it was last sent for approval (Pending Approvals' "waiting since"). */
  pending_since?: string | null;
  approved_at?: string | null;
  created_by: number;
  client_id: number;
  client_name: string;
  client_tin: string | null;
  created_by_name: string | null;
  approved_by_name: string | null;
  /** Credit / debit / refund notes: the invoice they correct. */
  original_invoice_number?: string | null;
}

export interface LhdnWindow {
  open: boolean;
  hoursLeft: number;
  closesAt: string | null;
  reason: string;
  rejectionRequestedAt: string | null;
  rejectionReason: string | null;
}

export interface InvoiceStats {
  total: string;
  drafts: string;
  pending_approval: string;
  approved: string;
  /** Requests approved today (Malaysia time), whatever happened to them since. */
  approved_today?: string;
  submitted: string;
  validated: string;
  cancelled: string;
  rejected: string;
  total_revenue: string;
}

export interface InvoiceListResponse {
  invoices: InvoiceListItem[];
  total: number;
  page: number;
  limit: number;
  stats: InvoiceStats;
}

// ── Full invoice detail (from GET /api/invoices/:id) ────────────
export interface InvoiceLine {
  id: number;
  invoice_id: number;
  line_number: number;
  description: string;
  classification_code: string;
  ptc_code: string | null;
  quantity: string;
  unit_code: string;
  unit_price: string;
  line_extension_amount: string;
  origin_country_code: string;
  allowance_charges: any[] | null;
  tax_lines: any[] | null;
}

export interface InvoiceDetail {
  id: number;
  company_id: number;
  client_id: number;
  invoice_number: string;
  reference_no: string | null;
  lhdn_uuid: string | null;
  lhdn_status: string | null;
  lhdn_rejection_requested_at?: string | null;
  validation_datetime: string | null;
  type_code: string;
  version: string;
  is_self_billed: boolean;
  is_consolidated: boolean;
  issue_date: string;
  issue_time: string;
  currency_code: string;
  tax_currency_code: string;
  currency_exchange_rate: string;
  billing_frequency: string | null;
  billing_period_start: string | null;
  billing_period_end: string | null;
  description: string | null;
  total_excluding_tax: string;
  total_tax_amount: string;
  total_including_tax: string;
  allowance_total_amount: string;
  charge_total_amount: string;
  rounding_amount: string;
  total_payable_amount: string;
  tax_option: string;
  incoterms: string | null;
  status: string;
  created_by: number;
  approved_by: number | null;
  created_at: string;
  updated_at: string;
  pending_since?: string | null;      // last sent for approval
  approved_at?: string | null;
  lhdn_cancelled_at?: string | null;
  /** Its history, oldest first (GET /api/invoices/:id). */
  events?: DocumentEvent[];
  lhdn_long_id?: string | null;
  /** Public MyInvois page of a validated document (what its QR code opens). */
  validation_link?: string | null;
  original_invoice_number?: string | null;
  original_invoice_id: number | null;
  original_invoice_uuid: string | null;
  /** Credit, debit and refund notes raised against this invoice (originals only). */
  adjustment_notes?: AdjustmentNotes | null;

  // Joined client fields
  client_name: string;
  client_tin: string | null;
  client_reg_type: string | null;
  client_reg_no: string | null;
  client_sst: string | null;
  client_phone: string | null;
  client_email: string | null;
  client_add1: string | null;
  client_add2: string | null;
  client_add3: string | null;
  client_city: string | null;
  client_state: string | null;
  client_postcode: string | null;
  client_country: string | null;

  // Audit names (joined)
  created_by_name: string | null;
  approved_by_name: string | null;

  // Joined company (seller) fields
  comp_name: string | null;
  comp_tin: string | null;
  comp_reg_type: string | null;
  comp_reg_no: string | null;
  comp_sst: string | null;
  comp_phone: string | null;
  comp_email: string | null;
  comp_add1: string | null;
  comp_add2: string | null;
  comp_add3: string | null;
  comp_city: string | null;
  comp_state: string | null;
  comp_postcode: string | null;
  comp_country: string | null;

  // Nested data
  lines: InvoiceLine[];
  shipping: any | null;
  payment: any | null;
  document_references: any[];
  doc_allowance_charges: any[];
  doc_tax_lines: any[];
  attachments: {
    id: number;
    file_name: string;
    file_size: number;
    mime_type: string | null;
    created_at: string;
  }[];
  // Additional fields stored on invoices row
  rejection_reason: string | null;
  /** JSON array of LHDN's reasons when it marked the document Invalid. */
  lhdn_validation_errors?: string | null;
  additional_info: string | null;
}

/** GET /api/invoices/lhdn-connection (admins). */
export interface LhdnConnection {
  /** The server's environment (LHDN_ENVIRONMENT in backend/.env), the same for every company. */
  environment: 'sandbox' | 'production' | 'not_configured';
  /** Credentials were saved for the other environment, so they are not used. */
  savedForEnvironment?: 'sandbox' | 'production' | null;
  /** company = this company's own saved credentials; none = not set up yet. */
  source: 'company' | 'none';
  /** True for the company owner only (the person who registered the company). */
  canEdit: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
  configured: boolean;
  clientId: string | null;
  hasSecondSecret: boolean;
  /** True once MyInvois has answered for these credentials (kept in the database). */
  tested: boolean;
  ok: boolean | null;
  /** When MyInvois last answered: a Test connection, the save, or any real token request. */
  checkedAt?: string | null;
  message: string;
  tokenExpiresAt?: string;
  signing: {
    mode: 'auto' | 'off';
    requested: boolean;
    documentVersion: '1.0' | '1.1';
    certificate: {
      configured: boolean;
      /** company = uploaded on the MyInvois API tab; server = the .env certificate issued to this company. */
      source?: 'company' | 'server';
      valid?: boolean;
      subject?: string;
      issuer?: string;
      organisation?: string | null;
      tin?: string | null;
      brn?: string | null;
      validTo?: string;
      daysLeft?: number;
      uploadedAt?: string;
      uploadedBy?: string | null;
      /** Why LHDN would reject it now (e.g. the company TIN was edited since the upload). */
      problems?: string[];
      error?: string;
    };
  };
  sync: {
    verdictMinutes: number;
    documentMinutes: number;
    verdictsAt: string | null;
    documentsAt: string | null;
    lastError: string | null;
  };
}

// ── Query filters ───────────────────────────────────────────────
export interface InvoiceListParams {
  search?: string;
  status?: string;
  typeCode?: string;
  page?: number;
  limit?: number;
  unapprovedOnly?: boolean;
  createdByMe?: boolean;
  /** Also list the self-billed twin of typeCode (01 → 01 and 11). */
  includeSelfBilled?: boolean;
}

@Injectable({
  providedIn: 'root',
})
export class InvoiceService {
  private readonly http = inject(HttpClient);
  private readonly api = '/api/invoices';

  /** Get the next sequential document number based on company settings and doc type */
  getNextInvoiceNumber(typeCode = '01', preview?: { format: string; prefix: string }): Observable<{
    invoiceNumber: string;
    nextSeq: number;
    settings: {
      defaultCurrency: string;
      defaultTaxType: string;
      defaultTaxRate: number;
      defaultPaymentMode: string;
      defaultPaymentTerms: number;
      autoValidateLhdn: boolean;
      digitalSignature: boolean;
    };
  }> {
    return this.http
      .get<ApiResponse<any>>(`${this.api}/next-number`, { params: { typeCode, ...(preview ?? {}) } })
      .pipe(map((res) => res.data));
  }

  /** Fetch paginated invoice list with optional filters */
  getInvoices(params: InvoiceListParams = {}): Observable<InvoiceListResponse> {
    let httpParams = new HttpParams();
    if (params.search) httpParams = httpParams.set('search', params.search);
    if (params.status) httpParams = httpParams.set('status', params.status);
    if (params.typeCode) httpParams = httpParams.set('typeCode', params.typeCode);
    if (params.page) httpParams = httpParams.set('page', params.page.toString());
    if (params.limit) httpParams = httpParams.set('limit', params.limit.toString());
    if (params.unapprovedOnly) httpParams = httpParams.set('unapprovedOnly', 'true');
    if (params.createdByMe) httpParams = httpParams.set('createdByMe', 'true');
    if (params.includeSelfBilled) httpParams = httpParams.set('includeSelfBilled', 'true');

    return this.http
      .get<ApiResponse<InvoiceListResponse>>(this.api, { params: httpParams })
      .pipe(map((res) => res.data));
  }

  /** Fetch full invoice detail by ID */
  getInvoiceById(id: number): Observable<InvoiceDetail> {
    return this.http
      .get<ApiResponse<InvoiceDetail>>(`${this.api}/${id}`)
      .pipe(map((res) => res.data));
  }

  /** Create a new invoice (or CN/DN/RN) */
  createInvoice(payload: any): Observable<any> {
    return this.http.post<ApiResponse<any>>(this.api, payload).pipe(map((res) => res.data));
  }

  /** Update LHDN status after submission */
  updateLhdnStatus(
    id: number,
    data: {
      lhdnUuid?: string;
      lhdnStatus?: string;
      validationDatetime?: string;
      status?: string;
    },
  ): Observable<any> {
    return this.http
      .patch<ApiResponse<any>>(`${this.api}/${id}/lhdn`, data)
      .pipe(map((res) => res.data));
  }

  /** Cancel an invoice */
  cancelInvoice(id: number): Observable<any> {
    return this.http
      .patch<ApiResponse<any>>(`${this.api}/${id}/cancel`, {})
      .pipe(map((res) => res.data));
  }

  /** Update an existing draft or rejected invoice */
  updateInvoice(id: number, payload: any): Observable<any> {
    return this.http
      .put<ApiResponse<any>>(`${this.api}/${id}`, payload)
      .pipe(map((res) => res.data));
  }

  /** Submit a draft invoice into the approval queue */
  submitForApproval(id: number): Observable<any> {
    return this.http
      .patch<ApiResponse<any>>(`${this.api}/${id}/submit`, {})
      .pipe(map((res) => res.data));
  }

  /** Approve an invoice for LHDN submission */
  approveInvoice(id: number): Observable<any> {
    return this.http
      .patch<ApiResponse<any>>(`${this.api}/${id}/approve`, {})
      .pipe(map((res) => res.data));
  }

  /** Resubmit a rejected invoice back to draft for editing */
  resubmitInvoice(id: number): Observable<any> {
    return this.http
      .patch<ApiResponse<any>>(`${this.api}/${id}/resubmit`, {})
      .pipe(map((res) => res.data));
  }

  /** Reject an invoice back to rejected state */
  rejectInvoice(id: number, reason?: string): Observable<any> {
    return this.http
      .patch<ApiResponse<any>>(`${this.api}/${id}/reject`, { reason })
      .pipe(map((res) => res.data));
  }

  /**
   * Fetch the UBL 2.1 document as text, for on-screen preview.
   * Same bytes the LHDN submission uses.
   */
  previewUbl(id: number, format: UblFormat): Observable<string> {
    return this.http.get(`${this.api}/${id}/preview-ubl`, {
      params: { format },
      responseType: 'text',
    });
  }

  /**
   * Download the UBL 2.1 document as a file.
   * Returns the blob plus the filename the server chose, so the caller doesn't
   * have to reconstruct it from the invoice number.
   */
  /** One attached file of a document (GET /api/invoices/:id/attachments/:attId). */
  attachment(id: number, attId: number): Observable<Blob> {
    return this.http.get(`${this.api}/${id}/attachments/${attId}`, { responseType: 'blob' });
  }

  downloadUbl(id: number, format: UblFormat): Observable<{ blob: Blob; fileName: string }> {
    return this.http
      .get(`${this.api}/${id}/download/${format}`, {
        observe: 'response',
        responseType: 'blob',
      })
      .pipe(
        map((res) => ({
          blob: res.body as Blob,
          fileName: parseFileName(res.headers.get('Content-Disposition'), format),
        })),
      );
  }

  // ── LHDN submission ───────────────────────────────────────────

  /**
   * Submits an approved invoice to LHDN MyInvois.
   *
   * The request can take up to about 30 seconds: the server submits, then polls for the
   * asynchronous validation verdict before replying. Callers should show a
   * spinner and not time out early.
   *
   * A 422 carries either pre-submission validation errors or LHDN's own
   * rejection detail, both under `error.data`.
   */
  submitToLhdn(id: number): Observable<LhdnSubmissionResult> {
    return this.http
      .post<ApiResponse<LhdnSubmissionResult>>(`${this.api}/${id}/submit-lhdn`, {})
      .pipe(map((res) => res.data));
  }

  /** The link to MyInvois, for admins. test = really ask MyInvois for a token. */
  getLhdnConnection(test = false): Observable<LhdnConnection> {
    return this.http
      .get<ApiResponse<LhdnConnection>>(`${this.api}/lhdn-connection${test ? '?test=1' : ''}`)
      .pipe(map((res) => res.data));
  }

  /** Company owner only. The secrets are stored encrypted and never returned. */
  saveLhdnCredentials(body: {
    clientId: string;
    clientSecret1: string;
    clientSecret2?: string;
  }): Observable<{ message: string; verified: boolean }> {
    return this.http
      .put<ApiResponse<{ verified: boolean }>>(`${this.api}/lhdn-credentials`, body)
      .pipe(map((res) => ({ message: res.message, verified: !!res.data?.verified })));
  }

  /** Company owner only. */
  removeLhdnCredentials(): Observable<string> {
    return this.http
      .delete<ApiResponse<unknown>>(`${this.api}/lhdn-credentials`)
      .pipe(map((res) => res.message));
  }

  /**
   * Company owner only. file = the .p12 / .pfx / .pem as base64. The backend
   * checks it against the company's TIN and BRN before keeping it; the
   * private key is stored encrypted and the password is not stored.
   */
  uploadSigningCertificate(file: string, password: string): Observable<string> {
    return this.http
      .put<ApiResponse<unknown>>(`${this.api}/lhdn-certificate`, { file, password })
      .pipe(map((res) => res.message));
  }

  /** Company owner only. */
  removeSigningCertificate(): Observable<string> {
    return this.http
      .delete<ApiResponse<unknown>>(`${this.api}/lhdn-certificate`)
      .pipe(map((res) => res.message));
  }

  /**
   * Full validation detail for a document already lodged with LHDN — this is
   * the call that explains WHY something was rejected.
   */
  getLhdnDetails(id: number): Observable<LhdnDocumentDetails> {
    return this.http
      .get<ApiResponse<LhdnDocumentDetails>>(`${this.api}/${id}/lhdn-details`)
      .pipe(map((res) => res.data));
  }

  // ── LHDN pre-submission validation ────────────────────────────────

  /**
   * Dry-run every LHDN field check without submitting anything.
   * Cheaper and safer than discovering the problem after LHDN has already
   * consumed a submission slot and logged a rejection against the taxpayer.
   */
  validateInvoice(id: number): Observable<ValidationResult> {
    return this.http
      .get<ApiResponse<ValidationResult>>(`${this.api}/${id}/validate`)
      .pipe(map((res) => res.data));
  }

  /**
   * Format-check a single field. Used for inline validation on blur, so the
   * user sees "TIN must end with 0" while typing rather than at submit time.
   */
  validateField(field: string, value: unknown): Observable<FieldCheck> {
    return this.http
      .post<ApiResponse<FieldCheck>>(`${this.api}/validate-field`, { field, value })
      .pipe(map((res) => res.data));
  }


  // ── Receipt reading (ai-service via backend) ────────────────────

  /**
   * Sends a receipt image or PDF to the backend, which runs it through the
   * ai-service and returns a draft invoice. Nothing is saved.
   *
   * The file goes as the raw request body (not multipart) so the backend
   * needs no upload middleware.
   */
  extractReceipt(file: File, force = false, llm: 'off' | 'ollama' | 'gemini' | null = null): Observable<ReceiptExtraction> {
    // force: read the photo even though the quality check turned it away.
    // llm:   the switch on the upload page (null = the server's default).
    let params = new HttpParams();
    if (force) params = params.set('force', 'true');
    if (llm) params = params.set('llm', llm);
    return this.http
      .post<ApiResponse<ReceiptExtraction>>(`${this.api}/extract-receipt`, file, {
        params,
        headers: {
          'Content-Type': file.type || 'application/octet-stream',
          'X-File-Name': encodeURIComponent(file.name),
        },
      })
      .pipe(map((res) => res.data));
  }

  // ── 72-hour MyInvois window (e-Invoice Guideline v4.8 §2.3.6) ───

  /** Whether the document can still be cancelled, and any buyer rejection request. */
  getLhdnWindow(id: number): Observable<LhdnWindow> {
    return this.http.get<ApiResponse<LhdnWindow>>(`${this.api}/${id}/lhdn-window`).pipe(map((res) => res.data));
  }

  /** Cancels a validated document in MyInvois. Refused after 72 hours. */
  cancelInLhdn(id: number, reason: string): Observable<ApiResponse<unknown>> {
    return this.http.post<ApiResponse<unknown>>(`${this.api}/${id}/lhdn-cancel`, { reason });
  }

  // ── Global search ──────────────────────────────────────────────

  /**
   * Searches every meaningful field on an invoice — number, client, TIN,
   * amounts, line items, status, the person who created it.
   */
  search(q: string, limit = 30): Observable<SearchResponse> {
    return this.http
      .get<ApiResponse<SearchResponse>>(`${this.api}/search`, {
        params: new HttpParams().set('q', q).set('limit', limit),
      })
      .pipe(map((res) => res.data));
  }
}

/** What POST /:id/submit-lhdn returns on success. */
export interface LhdnSubmissionResult {
  submissionUid?: string;
  uuid?: string;
  longId?: string;
  status?: string;
  dateTimeValidated?: string;
  /** True when the document was signed (version 1.1). */
  signed?: boolean;
  /** Set when LHDN accepted the document but is still validating it. */
  pending?: boolean;
  message?: string;
}

/** Validation detail from GET /:id/lhdn-details. */
export interface LhdnDocumentDetails {
  uuid?: string;
  longId?: string;
  status?: string;
  dateTimeReceived?: string;
  dateTimeValidated?: string;
  /** True when this lookup also recorded LHDN's verdict (the page should reload). */
  recorded?: boolean;
  validationResults?: {
    status?: string;
    validationSteps?: { name?: string; status?: string; error?: unknown }[];
  };
  [key: string]: unknown;
}

/** One problem found by the pre-submission validator. */
export interface ValidationIssue {
  /** Field key, e.g. "comp_phone" or "lines[0].quantity". */
  field: string;
  message: string;
  /** Human-facing grouping, e.g. "Supplier", "Line 3", "Totals". */
  path: string;
  severity: 'error' | 'warning';
}

export interface ValidationResult {
  valid: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
}

export interface FieldCheck {
  valid: boolean;
  message: string;
}



/** One line item read from a receipt, in the invoice form's field names. */
export interface ReceiptDraftItem {
  itemName: string;
  classifCode: string | null;
  uom: string;
  quantity: number;
  unitPrice: number;
  discount: number;
  taxType: string;
  taxPercent: number;
  confidence: number;
  classificationConfidence: number;
  classificationAlternatives: string[];
  classificationReason: string | null;
  /** As read from the receipt, before the user edits anything. */
  extractedDescription: string;
  extractedCode: string | null;
  /** Word ids (into ReceiptPage.words) per part: description, quantity, unit_price … */
  words?: Record<string, number[]> | null;
}

/** The page a receipt was read from, with every OCR word's box. */
export interface ReceiptPage {
  /** data: URL of the page picture (a photo, a screenshot or a rendered PDF page). */
  image: string;
  /** Multiply a word box by this to get image pixels. */
  imageScale: number;
  width: number;
  height: number;
  /** Word i = [text, x0, y0, x1, y1] in page units; i is the word id used everywhere. */
  words: [string, number, number, number, number][];
}

/** An address split into what the client and shipping forms hold. */
export interface ReceiptAddress {
  line1: string;
  line2: string;
  line3: string;
  postcode: string;
  city: string;
  /** LHDN state code (01 Johor … 16 Putrajaya, 17 not applicable), '' when unknown. */
  stateCode: string;
  /** 'postcode' when the state was not printed but worked out from the postcode. */
  stateFrom: 'printed' | 'postcode' | null;
  /** ISO 3166 alpha-3 (MYS), '' when unknown. */
  countryCode: string;
}

/** A header field the user should confirm, with the ai-service's confidence. */
export interface ReceiptReviewField {
  key: string;
  label: string;
  value: string;
  confidence: number;
  options: string[];
  /** printed | derived | anchor | memory | position … (null when not found) */
  source: string | null;
  /** The value as read, before the user edits it. */
  extracted: string | null;
  /** Word ids (into ReceiptPage.words) it was read from; [] when not found on the page. */
  words?: number[];
}

/** Photo quality from the ai-service (blur, exposure, resolution). */
export interface ReceiptQuality {
  label: 'good' | 'fair' | 'poor' | 'unreadable' | 'not_applicable';
  usable: boolean;
  blur_score?: number;
  width?: number;
  height?: number;
  warnings: string[];
  advice: string[];
}

/** How ready the extraction is to submit, as judged by the ai-service. */
export interface ReceiptReadiness {
  score: number;
  verdict: string;
  headline: string;
  reasons: string[];
  fix_first: string[];
}

/** The LLM's part in one read, in short: no prompt, no raw answer. */
export interface ReceiptLlmReport {
  choice: 'off' | 'ollama' | 'gemini' | null;
  used: boolean;
  provider: 'ollama' | 'gemini' | null;
  model: string | null;
  ms: number | null;
  filled: string[];
  replaced: string[];
  agreed: string[];
  skipped: string | null;
  error: string | null;
}

/** What POST /extract-receipt returns. */
export interface ReceiptExtraction {
  /** False when the quality check rejected the photo before reading it. */
  accepted: boolean;
  quality: ReceiptQuality | null;
  readiness: ReceiptReadiness | null;
  context: Record<string, unknown>;
  draft: {
    referenceNo: string | null;
    issueDate: string | null;
    issueTime: string | null;
    currency: string;
    paymentMode: string | null;
    taxOption: 'inclusive' | 'exclusive';
    discountAmount: number;
    chargeAmount: number;
    /** What the charge is, as printed ("Service Charge 10%"); null when none. */
    chargeReason?: string | null;
    roundingEnabled: boolean;
    items: ReceiptDraftItem[];
    /** The "Ship to" block, when the document prints one. */
    shipping?: { name: string | null; address: ReceiptAddress | null } | null;
  };
  parties: {
    supplierName: string | null;
    supplierTin: string | null;
    supplierRegNo: string | null;
    supplierSst: string | null;
    supplierPhone: string | null;
    supplierAddress?: ReceiptAddress | null;
    buyerName: string | null;
    buyerPhone?: string | null;
    buyerTin?: string | null;
    buyerRegNo?: string | null;
    buyerSst?: string | null;
    buyerAddress?: ReceiptAddress | null;
  };
  /** Sent back with the corrections so the ai-service learns this layout. */
  extractionId?: string | null;
  /** The page with every word's box; null if the ai-service did not return it. */
  page?: ReceiptPage | null;
  totals: {
    subtotal: number | null;
    totalTaxAmount: number | null;
    roundingAmount: number;
    totalPayable: number | null;
  };
  review: ReceiptReviewField[];
  /** What the LLM did on this read (the switch on the upload page). */
  llm?: ReceiptLlmReport | null;
  needsReview: string[];
  checks: { name: string; ok: boolean; detail: string }[];
  unparsedItems: string[];
}

/** One search hit. `matched_on` explains why the row is in the results. */
export interface SearchResult {
  id: number;
  invoice_number: string;
  reference_no: string | null;
  lhdn_uuid: string | null;
  type_code: string;
  status: string;
  lhdn_status: string | null;
  issue_date: string;
  currency_code: string;
  total_payable_amount: number;
  client_name: string | null;
  client_tin: string | null;
  created_by_name: string | null;
  matched_on: string;
  rank: number;
}

export interface SearchResponse {
  query: string;
  results: SearchResult[];
}

export type UblFormat = 'json' | 'xml';

/** Pulls filename="…" out of a Content-Disposition header, with a safe fallback. */
function parseFileName(disposition: string | null, format: UblFormat): string {
  const match = disposition?.match(/filename="?([^";]+)"?/i);
  return match?.[1] ?? `invoice.${format}`;
}

/** Triggers a browser download for a blob without leaking the object URL. */
export function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/** A note raised against an original invoice, as its details page lists it. */
export interface AdjustmentNote {
  id: number;
  invoice_number: string;
  type_code: string;
  kind: 'credit' | 'debit' | 'refund';
  status: string;
  lhdn_status: string | null;
  total_payable_amount: number;
  issue_date: string;
  validation_datetime: string | null;
  lhdn_cancelled_at: string | null;
}

/** The notes on an original and what they add up to. Only validated notes count. */
export interface AdjustmentNotes {
  notes: AdjustmentNote[];
  original: number;
  credited: number;
  debited: number;
  refunded: number;
  pending_credit: number;
  pending_debit: number;
  pending_refund: number;
  balance: number;
}