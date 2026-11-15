// frontend/src/app/core/services/dashboard.service.ts
import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { ApiResponse } from './invoice.service';

// ── Response shapes (mirror GET /api/invoices/dashboard) ─────────────────────

export interface DashboardTotals {
  total: number;
  submitted: number;
  valid: number;
  pending: number;
  invalid: number;
  cancelled: number;
  drafts: number;
  pendingApproval: number;
  approved: number;
  thisMonth: number;
  totalValue: number;
  totalTax: number;
  /** Percentage of submitted documents LHDN marked Valid. 0 when nothing sent. */
  passRate: number;
}

export interface MonthlySeries {
  labels: string[];
  submitted: number[];
  valid: number[];
}

export interface StatusSlice {
  label: string;
  value: number;
  color: string;
}

export interface TypeSlice {
  code: string;
  label: string;
  count: number;
  pct: number;
  color: string;
}

/** Classification mix. `code` is an LHDN classification code resolved to a
 *  human label on the client, which already ships the code tables. */
export interface ClassSlice {
  code: string;
  count: number;
  value: number;
  color: string;
}

export interface TopClient {
  name: string;
  init: string;
  clr: string;
  count: number;
  value: number;
  pct: number;
}

export interface AttentionItem {
  id: number;
  number: string;
  client: string;
  status: string;
  reason: string;
  date: string;
}

export interface RecentItem {
  id: number;
  number: string;
  client: string;
  init: string;
  clr: string;
  amount: number;
  currency: string;
  status: string;
  typeCode: string;
  date: string;
}

export type DashboardPeriodType = 'year' | 'month' | 'week';

/** The period the figures cover, as the backend resolved it. */
export interface DashboardPeriod {
  type: DashboardPeriodType | 'all';
  from: string | null; // YYYY-MM-DD
  to: string | null;   // last day, inclusive
  label: string;
}

export interface DashboardData {
  period: DashboardPeriod;
  totals: DashboardTotals;
  monthly: MonthlySeries;
  statusBreakdown: StatusSlice[];
  typeBreakdown: TypeSlice[];
  classBreakdown: ClassSlice[];
  topClients: TopClient[];
  attention: AttentionItem[];
  recent: RecentItem[];
}

@Injectable({ providedIn: 'root' })
export class DashboardService {
  private readonly http = inject(HttpClient);
  private readonly api = 'http://localhost:5001/api/invoices';

  /**
   * Every figure the dashboard renders, in one request.
   * @param months how many months of history the trend chart covers (1–24)
   */
  /**
   * period + date: the calendar year, month or Monday-to-Sunday week that
   * contains `date` (YYYY-MM-DD). Without them: all documents, last 12 months.
   */
  getDashboard(period?: DashboardPeriodType, date?: string): Observable<DashboardData> {
    let params = new HttpParams().set('months', 12);
    if (period) params = params.set('period', period);
    if (date) params = params.set('date', date);
    return this.http
      .get<ApiResponse<DashboardData>>(`${this.api}/dashboard`, { params })
      .pipe(map((res) => res.data));
  }
}