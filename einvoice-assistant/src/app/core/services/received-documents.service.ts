import { rejectionPending } from '../einvoice/rejection-request';
import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { ApiResponse, InvoiceDetail } from './invoice.service';

/** A document another business issued to this company (MyInvois "Received"). */
/** refreshed: MyInvois was asked just now; waitMinutes: asked too recently, try again after this. */
export interface ReceivedList {
  documents: ReceivedDocument[];
  lhdnConfigured: boolean;
  refreshed?: boolean;
  waitMinutes?: number;
}

export interface ReceivedDocument {
  id: number;
  uuid: string;
  long_id: string | null;
  internal_id: string | null;
  type_name: string | null;
  supplier_name: string | null;
  supplier_tin: string | null;
  total: number | null;
  issued_at: string | null;
  validated_at: string | null;
  status: string;
  reject_requested_at: string | null;
  reject_reason: string | null;
  reject_closes_at: string | null;
  can_reject: boolean;
}

export interface ReceivedParty {
  name: string | null;
  tin: string | null;
  registration: string | null;
  registrationType: string | null;
  sst: string | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  msic: string | null;
  activity: string | null;
}

export interface ReceivedLine {
  no: string | null;
  description: string | null;
  classification: string | null;
  quantity: number | null;
  unit: string | null;
  unitPrice: number | null;
  discount: number | null;
  subtotal: number | null;
  taxType: string | null;
  taxTypeName: string | null;
  taxRate: number | null;
  taxAmount: number | null;
}

/** The supplier's document as submitted to LHDN, laid out for reading. */
export interface ReceivedDetails {
  number: string | null;
  typeCode: string | null;
  typeName: string | null;
  issueDate: string | null;
  issueTime: string | null;
  currency: string;
  exchangeRate: number | null;
  reference: string | null;
  supplier: ReceivedParty | null;
  buyer: ReceivedParty | null;
  lines: ReceivedLine[];
  taxes: { type: string | null; name: string | null; taxable: number | null; amount: number | null }[];
  totals: {
    subtotal: number | null; excludingTax: number | null; tax: number | null; includingTax: number | null;
    discount: number | null; charges: number | null; rounding: number | null; payable: number | null;
  };
  paymentMode: string | null;
  paymentTerms: string | null;
  signed: boolean;
}

/** One received document with the supplier's full document. format: how the supplier submitted it. */
export interface ReceivedDocumentFull extends ReceivedDocument {
  format: 'json' | 'xml' | null;
  details: ReceivedDetails | null;
  validation_link: string | null;
  raw_fetched_at: string | null;
}

@Injectable({ providedIn: 'root' })
export class ReceivedDocumentsService {
  private http = inject(HttpClient);
  private readonly api = '/api/received-documents';

  list(refresh = false): Observable<ApiResponse<ReceivedList>> {
    return this.http.get<ApiResponse<ReceivedList>>(this.api, {
      params: refresh ? new HttpParams().set('refresh', 'true') : undefined,
    });
  }

  get(uuid: string): Observable<ApiResponse<ReceivedDocumentFull>> {
    return this.http.get<ApiResponse<ReceivedDocumentFull>>(`${this.api}/${encodeURIComponent(uuid)}`);
  }

  /** The document exactly as the supplier submitted it (JSON or XML file). */
  /** The document as JSON or XML. A JSON document can be had as XML too. */
  download(uuid: string, format?: 'json' | 'xml'): Observable<Blob> {
    const params = format ? new HttpParams().set('format', format) : undefined;
    return this.http.get(`${this.api}/${encodeURIComponent(uuid)}/download`, { responseType: 'blob', params });
  }

  reject(uuid: string, reason: string): Observable<ApiResponse<ReceivedDocument>> {
    return this.http.post<ApiResponse<ReceivedDocument>>(`${this.api}/${encodeURIComponent(uuid)}/reject`, { reason });
  }
}

/** "_CANCELLED" etc.: a downloaded copy says when it no longer counts. */
export const receivedStatusSuffix = (r: { status?: string; reject_requested_at?: string | null; validated_at?: string | null }): string =>
  r.status === 'Cancelled' ? '_CANCELLED' : r.status === 'Invalid' ? '_INVALID' : receivedRejectionPending(r) ? '_REJECTION-REQUESTED' : '';

/** A rejection request on a received document, while it can still be acted on (72 hours from validation). */
export const receivedRejectionPending = (r: { status?: string; reject_requested_at?: string | null; validated_at?: string | null }): boolean =>
  rejectionPending({ status: r.status === 'Valid' ? 'validated' : String(r.status || ''),
    lhdn_rejection_requested_at: r.reject_requested_at, validation_datetime: r.validated_at });

/**
 * A received document in the shape the PDF is drawn from, so a received
 * e-Invoice prints like one of the company's own. The issuer is the supplier,
 * or the buyer for a self-billed document.
 */
export const receivedAsInvoice = (r: ReceivedDocumentFull): InvoiceDetail | null => {
  const d = r.details;
  if (!d) return null;
  const selfBilled = ['11', '12', '13', '14'].includes(d.typeCode || '');
  const [issuer, other] = selfBilled ? [d.buyer, d.supplier] : [d.supplier, d.buyer];
  const party = (prefix: 'comp' | 'client', p: ReceivedParty | null) => ({
    [`${prefix}_name`]: p?.name ?? null,
    [`${prefix}_tin`]: p?.tin ?? null,
    [`${prefix}_reg_type`]: p?.registrationType ?? null,
    [`${prefix}_reg_no`]: p?.registration ?? null,
    [`${prefix}_sst`]: p?.sst ?? null,
    [`${prefix}_add1`]: p?.address ?? null,
    [`${prefix}_email`]: p?.email ?? null,
    [`${prefix}_phone`]: p?.phone ?? null,
  });
  const status = r.status === 'Valid' ? 'validated' : r.status === 'Cancelled' ? 'cancelled' : r.status === 'Invalid' ? 'invalid' : 'submitted';
  return {
    id: 0,
    type_code: d.typeCode || '01',
    is_self_billed: selfBilled,
    invoice_number: d.number || r.internal_id || r.uuid,
    issue_date: d.issueDate,
    issue_time: d.issueTime,
    currency_code: d.currency || 'MYR',
    currency_exchange_rate: d.exchangeRate,
    original_invoice_number: d.reference,
    status,
    lhdn_uuid: r.uuid,
    validation_link: r.validation_link,
    validation_datetime: r.validated_at,
    rejection_requested_at: r.reject_requested_at,
    rejection_reason: r.reject_reason,
    ...party('comp', issuer),
    ...party('client', other),
    lines: d.lines.map((l) => ({
      description: l.description,
      classification_code: l.classification,
      quantity: l.quantity,
      unit_code: l.unit,
      unit_price: l.unitPrice,
      line_extension_amount: l.subtotal,
      allowance_charges: l.discount ? [{ charge_indicator: false, amount: l.discount }] : [],
      tax_lines: [{ tax_type_code: l.taxType, tax_percent: l.taxRate, tax_amount: l.taxAmount }],
    })),
    total_excluding_tax: d.totals.excludingTax,
    total_tax_amount: d.totals.tax,
    total_including_tax: d.totals.includingTax,
    total_payable_amount: d.totals.payable,
    allowance_total_amount: d.totals.discount,
    charge_total_amount: d.totals.charges,
    rounding_amount: d.totals.rounding,
  } as unknown as InvoiceDetail;
};
