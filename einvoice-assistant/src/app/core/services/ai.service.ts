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
  private readonly api = '/api/ai';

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

  /** The LLM switch on the upload page: Off / Ollama / Gemini, and which this server can use. */
  llmOptions(): Observable<LlmOptions> {
    return this.http.get<ApiResponse<LlmOptions>>(`${this.api}/llm-options`).pipe(map((r) => r.data));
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

  /**
   * Codes for every line of one document. Lines the classifier was unsure
   * about are settled by the local LLM from a short list of codes.
   */
  classifyBatch(items: { description: string }[], supplierName?: string | null, context?: unknown): Observable<ClassificationBatch> {
    return this.http
      .post<ApiResponse<ClassificationBatch>>(`${this.api}/classify-batch`, { items, supplierName, context })
      .pipe(map((r) => r.data));
  }

  /** Tells the ai-service what the user kept or changed, so it learns. */
  sendCorrections(payload: AiCorrections): Observable<unknown> {
    return this.http.post<ApiResponse<unknown>>(`${this.api}/corrections`, payload).pipe(map((r) => r.data));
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
  /** memory | rule | context | model | gate | default | llm */
  source: string;
  reason: string;
  /** When the LLM decided: what the classifier had said. */
  classifier?: { code: string; confidence: number; source: string };
}

export interface ClassificationBatch {
  items: ClassificationSuggestion[];
  /** What the LLM tie-breaker did for this document. */
  llm: { used: boolean; asked: number; changed: number; ms?: number; model?: string; skipped?: string; error?: string };
}

/** The ai-service's POST /corrections body. */
export interface AiCorrections {
  document_id?: string;
  /** From the extraction: lets the ai-service learn the document's LAYOUT. */
  extraction_id?: string | null;
  supplier_name?: string | null;
  /**
   * `corrected` is null when the user kept the value. `words` are the word ids
   * the user pointed at on the receipt; left out, the ai-service uses the words
   * the value was read from (when it is unchanged).
   */
  fields: Record<string, { extracted: string | null; corrected: string | null; words?: number[] }>;
  items: {
    description: string;
    corrected_description: string | null;
    extracted_code: string | null;
    corrected_code: string | null;
    /** Word ids per part, so the item columns of this layout are learned too. */
    words?: Record<string, number[]>;
  }[];
}

/** Which LLM reads a receipt: none (rules and learned layouts only), the local Ollama, or Google's Gemini. */
export type LlmChoice = 'off' | 'ollama' | 'gemini';

export interface LlmOption {
  id: LlmChoice;
  available: boolean;
  /** Why it cannot be picked on this server now. */
  reason: string | null;
  model?: string;
  models?: { model: string; state: 'ready' | 'resting'; reason?: string; until?: string }[];
  sends_image?: boolean;
}

export interface LlmOptions {
  /** The server's own setting, used until the user picks. */
  default: LlmChoice;
  options: LlmOption[];
}

