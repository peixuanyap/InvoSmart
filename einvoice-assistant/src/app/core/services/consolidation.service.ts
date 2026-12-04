import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { ApiResponse, InvoiceDetail } from './invoice.service';

// ── Types (backend/src/controllers/consolidationController.js) ─────────────

export type BatchType = 'public_sales' | 'individual_payments';
export type Grouping = 'range' | 'receipt' | 'branch';
export type Phase = 'open' | 'ready' | 'submitted' | 'validated' | 'rejected' | 'cancelled';

export interface BatchPhase {
  phase: Phase;
  canEdit: boolean;
  canSubmit: boolean;
  overdue: boolean;
  deadline: string;
  daysLeft: number;
}

export interface ConsolidationBatch {
  id: number;
  period_month: string;
  type: BatchType;
  sb_reason: string | null;
  branch: string | null;
  status: string;
  deadline: string;
  grouping: Grouping;
  invoice_id: number | null;
  invoice_number: string | null;
  lhdn_uuid: string | null;
  lhdn_long_id?: string | null;
  submitted_at: string | null;
  validated_at: string | null;
  rejection_reason: string | null;
  // list only
  row_count?: number;
  total_excl?: number;
  total_tax?: number;
  error_count?: number;
  phase?: BatchPhase;
}

export interface EntryIssue {
  code: string;
  message: string;
  severity: 'error' | 'warning';
}

export interface ConsolidationEntry {
  id: number;
  entry_date: string;
  ref_from: string;
  ref_to: string | null;
  description: string | null;
  amount_excl: number;
  tax_type: string;
  tax_rate: number;
  tax_amount: number;
  branch: string | null;
  source: string;
  attachment_id: number | null;
  status: 'ok' | 'warning' | 'error' | 'moved_out';
  issues: EntryIssue[];
  moved_to_invoice_id: number | null;
}

/** A row as the API takes it (camelCase). */
export interface EntryInput {
  entryDate?: string | null;
  refFrom?: string;
  refTo?: string | null;
  description?: string | null;
  amountExcl?: number | null;
  taxType?: string;
  taxRate?: number | null;
  taxAmount?: number | null;
  branch?: string | null;
  source?: string;
  attachmentId?: number | null;
}

export interface BatchView {
  batch: ConsolidationBatch;
  phase: BatchPhase;
  summary: { rows: number; receipts: number; totalExcl: number; totalTax: number; totalIncl: number; movedOut: number };
  entries: ConsolidationEntry[];
  errorCount: number;
  warningCount: number;
  excludedActivity: { key: string; label: string } | null;
  typeLabel: string;
  addedIds?: number[];
  invoiceId?: number;
  invoiceNumber?: string;
  uuid?: string;
}

export interface ConsolidationRules {
  types: Record<BatchType, { typeCode: string; label: string }>;
  selfBilledReasons: Record<string, string>;
  excludedActivity: { key: string; label: string } | null;
  msicCode: string | null;
  today: string;
}

export interface BatchPreview {
  grouping: Grouping;
  lines: {
    description: string; refFrom: string; refTo: string; branch: string | null;
    amountExcl: number; taxAmount: number; taxType: string; taxRate: number; entryIds: number[];
  }[];
  totals: { excl: number; tax: number; incl: number };
  invoiceNumber: string;
  ubl: unknown;
  /** The same document as an invoice record (draft), for the PDF. */
  record: InvoiceDetail | null;
  validation: { valid: boolean; errors: { field?: string; message: string }[]; warnings: { field?: string; message: string }[] };
  phase: BatchPhase;
  errorCount: number;
}

export interface ScanResult {
  accepted: boolean;
  quality: unknown;
  row: EntryInput;
  confidence: Record<string, number>;
  supplierName: string | null;
  totalPayable: number | null;
}

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

@Injectable({ providedIn: 'root' })
export class ConsolidationService {
  private http = inject(HttpClient);
  private readonly api = '/api/consolidations';

  rules(): Observable<ConsolidationRules> {
    return this.http.get<ApiResponse<ConsolidationRules>>(`${this.api}/rules`).pipe(map((r) => r.data));
  }

  list(filter: { month?: string; type?: BatchType } = {}): Observable<ConsolidationBatch[]> {
    let params = new HttpParams();
    if (filter.month) params = params.set('month', filter.month);
    if (filter.type) params = params.set('type', filter.type);
    return this.http.get<ApiResponse<ConsolidationBatch[]>>(this.api, { params }).pipe(map((r) => r.data));
  }

  create(body: { month: string; type: BatchType; sbReason?: string; branch?: string; grouping?: Grouping }): Observable<BatchView> {
    return this.http.post<ApiResponse<BatchView>>(this.api, body).pipe(map((r) => r.data));
  }

  get(id: number): Observable<BatchView> {
    return this.http.get<ApiResponse<BatchView>>(`${this.api}/${id}`).pipe(map((r) => r.data));
  }

  update(id: number, body: { grouping?: Grouping; branch?: string; sbReason?: string }): Observable<BatchView> {
    return this.http.patch<ApiResponse<BatchView>>(`${this.api}/${id}`, body).pipe(map((r) => r.data));
  }

  addRows(id: number, rows: EntryInput[]): Observable<ApiResponse<BatchView>> {
    return this.http.post<ApiResponse<BatchView>>(`${this.api}/${id}/entries`, { rows });
  }

  updateRow(id: number, entryId: number, patch: EntryInput): Observable<BatchView> {
    return this.http.put<ApiResponse<BatchView>>(`${this.api}/${id}/entries/${entryId}`, patch).pipe(map((r) => r.data));
  }

  deleteRows(id: number, ids: number[]): Observable<ApiResponse<BatchView>> {
    return this.http.delete<ApiResponse<BatchView>>(`${this.api}/${id}/entries`, { body: { ids } });
  }

  addDaily(id: number): Observable<ApiResponse<BatchView>> {
    return this.http.post<ApiResponse<BatchView>>(`${this.api}/${id}/daily`, {});
  }

  importFile(id: number, file: File): Observable<ApiResponse<BatchView>> {
    const type = /\.xlsx$/i.test(file.name) ? XLSX_MIME : 'text/csv';
    return this.http.post<ApiResponse<BatchView>>(`${this.api}/${id}/import`, file, {
      headers: { 'Content-Type': type, 'X-File-Name': encodeURIComponent(file.name) },
    });
  }

  templateUrl(format: 'xlsx' | 'csv', type: BatchType): string {
    return `${this.api}/template.${format}?type=${type}`;
  }

  downloadTemplate(format: 'xlsx' | 'csv', type: BatchType): Observable<Blob> {
    return this.http.get(this.templateUrl(format, type), { responseType: 'blob' });
  }

  scan(id: number, file: File, force = false): Observable<ScanResult> {
    return this.http
      .post<ApiResponse<ScanResult>>(`${this.api}/${id}/scan`, file, {
        params: force ? new HttpParams().set('force', 'true') : undefined,
        headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name) },
      })
      .pipe(map((r) => r.data));
  }

  attachment(id: number, attId: number): Observable<Blob> {
    return this.http.get(`${this.api}/${id}/attachments/${attId}`, { responseType: 'blob' });
  }

  moveOut(id: number, entryId: number, clientId: number): Observable<ApiResponse<BatchView>> {
    return this.http.post<ApiResponse<BatchView>>(`${this.api}/${id}/entries/${entryId}/move-out`, { clientId });
  }

  preview(id: number, grouping: Grouping): Observable<BatchPreview> {
    return this.http
      .get<ApiResponse<BatchPreview>>(`${this.api}/${id}/preview`, { params: new HttpParams().set('grouping', grouping) })
      .pipe(map((r) => r.data));
  }

  /** The document the preview shows, as the JSON or XML file MyInvois would get. */
  downloadDocument(id: number, grouping: Grouping, format: 'json' | 'xml'): Observable<{ blob: Blob; fileName: string }> {
    return this.http
      .get(`${this.api}/${id}/download/${format}`, {
        params: new HttpParams().set('grouping', grouping),
        observe: 'response',
        responseType: 'blob',
      })
      .pipe(map((res) => {
        const m = /filename="?([^";]+)"?/i.exec(res.headers.get('Content-Disposition') || '');
        return { blob: res.body as Blob, fileName: m ? m[1] : `consolidated-${id}.${format}` };
      }));
  }

  submit(id: number, grouping: Grouping): Observable<ApiResponse<BatchView>> {
    return this.http.post<ApiResponse<BatchView>>(`${this.api}/${id}/submit`, { grouping });
  }
}
