import { Injectable, computed, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';

/** GET /api/invoices/lhdn-status: is this company connected to MyInvois, and who can connect it. */
export interface LhdnStatus {
  /** connected; missing = no Client ID and Secret yet; refused = MyInvois refused the saved ones. */
  state: 'connected' | 'missing' | 'refused';
  environment: string;
  savedForEnvironment: string | null;
  isOwner: boolean;
  ownerName: string | null;
  /** Where the owner adds them, as the app names it ("Settings → Profile → MyInvois API"). */
  where: string;
}

/**
 * The company's MyInvois connection, loaded once after sign-in and again when
 * the owner saves credentials. Read by the reminder banner, the owner's
 * one-time welcome and the notes on forms that need LHDN.
 */
@Injectable({ providedIn: 'root' })
export class LhdnStatusService {
  private readonly http = inject(HttpClient);
  readonly status = signal<LhdnStatus | null>(null);

  /** Not connected (or refused): actions that need LHDN cannot work. Unknown counts as connected. */
  readonly blocked = computed(() => { const s = this.status(); return !!s && s.state !== 'connected'; });
  readonly isOwner = computed(() => !!this.status()?.isOwner);

  load() {
    this.http.get<{ data: LhdnStatus }>('/api/invoices/lhdn-status').subscribe({
      next: (r) => this.status.set(r?.data ?? null),
      error: () => { /* unknown: say nothing rather than a wrong warning */ },
    });
  }

  clear() { this.status.set(null); }
}

/** What the user is told, by who they are and what is wrong. `action` names what is blocked. */
export const lhdnMessage = (s: LhdnStatus | null, action = 'send e-Invoices to LHDN'): string => {
  if (!s || s.state === 'connected') return '';
  if (s.state === 'refused') {
    return s.isOwner
      ? `MyInvois refused the saved Client ID and Secret, so you cannot ${action}. Check them under ${s.where}.`
      : `MyInvois refused this company's saved Client ID and Secret, so you cannot ${action}. Ask the owner${s.ownerName ? `, ${s.ownerName},` : ''} to check them.`;
  }
  const other = s.savedForEnvironment && s.savedForEnvironment !== s.environment
    ? ` The ones saved are for ${s.savedForEnvironment}; InvoSmart now uses ${s.environment}.` : '';
  return s.isOwner
    ? `Connect your company to MyInvois to ${action}. Add your Client ID and Secret under ${s.where}.${other}`
    : `Your company is not connected to MyInvois yet, so you cannot ${action}. Ask the owner${s.ownerName ? `, ${s.ownerName},` : ''} to add the Client ID and Secret.${other}`;
};
