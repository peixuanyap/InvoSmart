import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { ApiResponse } from './invoice.service';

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
  download(uuid: string): Observable<Blob> {
    return this.http.get(`${this.api}/${encodeURIComponent(uuid)}/download`, { responseType: 'blob' });
  }

  reject(uuid: string, reason: string): Observable<ApiResponse<ReceivedDocument>> {
    return this.http.post<ApiResponse<ReceivedDocument>>(`${this.api}/${encodeURIComponent(uuid)}/reject`, { reason });
  }
}
