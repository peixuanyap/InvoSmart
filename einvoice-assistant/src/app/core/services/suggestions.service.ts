import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable, map } from 'rxjs';

/** A line item the company has invoiced before. */
export interface ItemSuggestion {
  key: string;
  description: string;
  uom: string | null;
  classifCode: string | null;
  taxType: string | null;
  taxPercent: number | null;
  lastPrice: number;
  usualPrice: number;
  /** Which price users of this company usually take for this item. */
  preferredPrice: 'last' | 'usual';
  uses: number;
  lastUsed: string;
  similarity: number;
  score: number;
}

/** What the last invoice to a client used. */
export interface LastClientDetails {
  invoice: { id: number; number: string; issueDate: string };
  currency: string | null;
  payment: { mode: string | null; payeeAccountNo: string | null; termsNote: string | null } | null;
  shipping: {
    recipientName: string | null; recipientTin: string | null; recipientBrn: string | null;
    addLine1: string | null; addLine2: string | null; addLine3: string | null;
    city: string | null; state: string | null; postcode: string | null; countryCode: string | null;
  } | null;
}

/** A saved client that a name, TIN or registration number seems to refer to. */
export interface ClientMatch {
  id: number;
  name: string;
  tin: string | null;
  registrationNo: string | null;
  /** tin / brn: the same number exactly · name: a similar name */
  reason: 'tin' | 'brn' | 'name';
  score: number;
  /** exact: a database check · ai: the ai-service's name similarity · text: plain text similarity */
  source: 'exact' | 'ai' | 'text';
}

/** Suggestions from the company's past invoices (backend /api/suggestions). */
@Injectable({ providedIn: 'root' })
export class SuggestionsService {
  private readonly http = inject(HttpClient);
  private readonly api = '/api/suggestions';

  items(q: string, currency = 'MYR'): Observable<{ items: ItemSuggestion[]; source: string }> {
    const params = new HttpParams().set('q', q).set('currency', currency || 'MYR');
    return this.http.get<any>(`${this.api}/items`, { params }).pipe(map((r) => r.data ?? { items: [], source: 'none' }));
  }

  lastForClient(clientId: number, typeCode = '01'): Observable<LastClientDetails | null> {
    return this.http.get<any>(`${this.api}/clients/${clientId}/last`, { params: { typeCode } }).pipe(map((r) => r.data ?? null));
  }

  matchClient(body: { name?: string; tin?: string; regNo?: string; excludeId?: number | null }): Observable<ClientMatch[]> {
    return this.http.post<any>(`${this.api}/client-match`, body).pipe(map((r) => r.data?.matches ?? []));
  }

  /** Remembers what was picked or dismissed, so suggestions improve. */
  feedback(kind: 'item' | 'client_details' | 'client_match', key: string, action: 'picked' | 'dismissed', choice?: string) {
    this.http.post(`${this.api}/feedback`, { kind, key, action, choice }).subscribe({ error: () => {} });
  }
}

/**
 * The payment-terms form fields from the note stored with an invoice:
 * "Net 45 days" → net, 45 · "End of month" → eom · "Cash on delivery" → cod.
 * Several terms are stored as JSON; the first one is used.
 */
export const termsFromNote = (note: string | null | undefined): { paymentTermType: string; paymentDays: number } | null => {
  const t = String(note ?? '').trim();
  if (!t) return null;
  if (t.startsWith('[')) {
    try {
      const first = JSON.parse(t)?.[0];
      if (first?.termType) return { paymentTermType: first.termType, paymentDays: Number(first.days) || 0 };
    } catch { /* not JSON after all */ }
  }
  const net = /^net\s+(\d+)\s*days?$/i.exec(t);
  if (net) return { paymentTermType: 'net', paymentDays: Number(net[1]) };
  if (/^end of month$/i.test(t)) return { paymentTermType: 'eom', paymentDays: 0 };
  if (/^cash on delivery$/i.test(t)) return { paymentTermType: 'cod', paymentDays: 0 };
  return { paymentTermType: 'custom', paymentDays: 0 };
};
