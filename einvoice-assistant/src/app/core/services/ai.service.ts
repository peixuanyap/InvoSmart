import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { ApiResponse, ReceiptQuality } from './invoice.service';

/**
 * Everything the ai-service offers, reached through the backend's /api/ai
 * routes (the browser never calls the ai-service directly). Receipt
 * extraction itself lives on InvoiceService.extractReceipt.
 */
@Injectable({ providedIn: 'root' })
export class AiService {
  private http = inject(HttpClient);
  private readonly api = 'http://localhost:5001/api/ai';

  /** Files go as the raw request body with their own Content-Type. */
  private fileHeaders(file: File) {
    return {
      'Content-Type': file.type || 'application/octet-stream',
      'X-File-Name': encodeURIComponent(file.name),
    };
  }

  health(): Observable<AiHealth> {
    return this.http.get<ApiResponse<AiHealth>>(`${this.api}/health`).pipe(map((r) => r.data));
  }

  /** Photo quality only, no reading. Fast enough to run as soon as a photo is chosen. */
  quality(file: File): Observable<ReceiptQuality> {
    return this.http
      .post<ApiResponse<ReceiptQuality>>(`${this.api}/quality`, file, { headers: this.fileHeaders(file) })
      .pipe(map((r) => r.data));
  }

  /** PNG of the page with each extracted value boxed and labelled (images only). */
  annotate(file: File): Observable<Blob> {
    return this.http.post(`${this.api}/annotate`, file, { headers: this.fileHeaders(file), responseType: 'blob' });
  }

  /** PNG of the original photo next to what the OCR engine was given (images only). */
  compare(file: File): Observable<Blob> {
    return this.http.post(`${this.api}/compare`, file, { headers: this.fileHeaders(file), responseType: 'blob' });
  }

  /** Suggests an LHDN classification code for one item description. */
  classify(description: string, supplierName?: string | null, context?: unknown): Observable<ClassificationSuggestion> {
    return this.http
      .post<ApiResponse<ClassificationSuggestion>>(`${this.api}/classify`, { description, supplierName, context })
      .pipe(map((r) => r.data));
  }

  /** Tells the ai-service what the user kept or changed, so it learns. */
  sendCorrections(payload: AiCorrections): Observable<unknown> {
    return this.http.post<ApiResponse<unknown>>(`${this.api}/corrections`, payload).pipe(map((r) => r.data));
  }

  learningStats(): Observable<Record<string, unknown>> {
    return this.http.get<ApiResponse<Record<string, unknown>>>(`${this.api}/learning/stats`).pipe(map((r) => r.data));
  }

  exportCorrections(): Observable<Blob> {
    return this.http.get(`${this.api}/corrections/export`, { responseType: 'blob' });
  }

  retrain(): Observable<{ status: string }> {
    return this.http.post<ApiResponse<{ status: string }>>(`${this.api}/retrain`, {}).pipe(map((r) => r.data));
  }

  retrainStatus(): Observable<RetrainStatus> {
    return this.http.get<ApiResponse<RetrainStatus>>(`${this.api}/retrain/status`).pipe(map((r) => r.data));
  }
}

export interface AiHealth {
  status: string;
  classifier_loaded: boolean;
  codes: number;
  ocr_engines: string[];
  ocr_default: string;
}

export interface ClassificationSuggestion {
  code: string | null;
  confidence: number;
  alternatives: { code: string; confidence?: number }[];
  source: string;
  reason: string;
}

/** The ai-service's POST /corrections body. */
export interface AiCorrections {
  document_id?: string;
  supplier_name?: string | null;
  fields: Record<string, { extracted: string | null; corrected: string | null }>;
  items: {
    description: string;
    corrected_description: string | null;
    extracted_code: string | null;
    corrected_code: string | null;
  }[];
}

export interface RetrainStatus {
  running: boolean;
  last_result: string | null;
  last_error: string | null;
  finished_at: number | null;
}
