import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable, map } from 'rxjs';

/** One change a fix makes to the invoice form, e.g. items.0.taxType = '02'. */
export interface FormChange { control: string; value: any; }

export type PrecheckFix =
  | { type: 'form'; label: string; changes: FormChange[] }
  | { type: 'client'; label: string; clientId: number }
  | { type: 'action'; label: string; action: 'verify_tin'; clientId: number }
  | { type: 'open'; label: string; route: string };

export interface PrecheckFinding {
  id: string;
  severity: 'error' | 'warning' | 'tip';
  /** rule: LHDN's rules · ml: the classifier or the company's own price history · data: its records */
  source: 'rule' | 'ml' | 'data';
  title: string;
  message: string;
  section: 'billing' | 'general' | 'items' | 'payment' | 'company';
  line?: number;
  confidence?: number;
  fix?: PrecheckFix;
  /** When there is more than one sensible fix: each is a button. `fix` is the first. */
  choices?: PrecheckFix[];
  /** Every line the finding covers (`line` is the first). */
  lines?: number[];
  dismissed?: boolean;
}

export interface PrecheckResult {
  invoiceId: number;
  status: string;
  checkedAt: string;
  findings: PrecheckFinding[];
  summary: { errors: number; warnings: number; tips: number; dismissed: number };
  ai: { classifier: boolean; exchangeRate: boolean | null };
}

export interface LhdnExplanation {
  reason: string;
  code: string | null;
  title: string;
  what: string;
  fix: string[];
  /** lhdn-guide: written from LHDN's error pages · ai: the LLM · lhdn-step: what the validator checks */
  source: 'lhdn-guide' | 'ai' | 'lhdn-step';
  actions: PrecheckFix[];
}

/** The pre-submission check and the explanations of LHDN rejections. */
@Injectable({ providedIn: 'root' })
export class PrecheckService {
  private readonly http = inject(HttpClient);
  private readonly api = '/api/invoices';

  check(invoiceId: number): Observable<PrecheckResult> {
    return this.http.get<any>(`${this.api}/${invoiceId}/precheck`).pipe(map((r) => r.data));
  }

  /** What the user did with a finding: remembered, and counted for reporting. */
  feedback(invoiceId: number, f: PrecheckFinding, action: 'applied' | 'dismissed'): Observable<unknown> {
    return this.http.post(`${this.api}/${invoiceId}/precheck/feedback`, { findingId: f.id, source: f.source, action });
  }

  lhdnHelp(invoiceId: number): Observable<LhdnExplanation[]> {
    return this.http.get<any>(`${this.api}/${invoiceId}/lhdn-help`).pipe(map((r) => r.data?.explanations ?? []));
  }

  /** Asks LHDN about a client's TIN now (the same check as on the Clients page). */
  verifyTin(clientId: number): Observable<{ tin_validated: boolean | null; tin_validation_message?: string }> {
    return this.http.post<any>(`/api/clients/${clientId}/verify-tin`, {}).pipe(map((r) => r.data ?? {}));
  }
}
