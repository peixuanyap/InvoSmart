// frontend/src/app/core/services/notification.service.ts
import { Injectable, inject, signal, computed } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable, timer, Subscription } from 'rxjs';
import { map, switchMap } from 'rxjs/operators';
import { ApiResponse } from './invoice.service';

export type NotificationSeverity = 'info' | 'success' | 'warning' | 'error';

export interface AppNotification {
  id: number;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
  invoice_id: number | null;
  severity: NotificationSeverity;
  read_at: string | null;
  created_at: string;
  actor_name: string | null;
}

@Injectable({ providedIn: 'root' })
export class NotificationService {
  private readonly http = inject(HttpClient);
  private readonly api = '/api/notifications';

  /** Shared state — the bell badge and the dropdown read the same signals. */
  readonly items = signal<AppNotification[]>([]);
  readonly unread = signal(0);
  readonly loading = signal(false);
  readonly error = signal('');

  readonly hasUnread = computed(() => this.unread() > 0);
  /** Badge caps at 99+ so a long backlog doesn't break the layout. */
  readonly badge = computed(() => {
    const n = this.unread();
    return n > 99 ? '99+' : String(n);
  });

  private poller?: Subscription;

  /** Loads the feed and the unread count in one request. */
  load(unreadOnly = false, limit = 20) {
    this.loading.set(true);
    this.error.set('');

    this.http
      .get<ApiResponse<{ items: AppNotification[]; unread: number }>>(this.api, {
        params: new HttpParams()
          .set('unread', String(unreadOnly))
          .set('limit', limit),
      })
      .pipe(map((r) => r.data))
      .subscribe({
        next: (d) => {
          this.items.set(d.items ?? []);
          this.unread.set(d.unread ?? 0);
          this.loading.set(false);
        },
        error: () => {
          this.error.set('Could not load notifications.');
          this.loading.set(false);
        },
      });
  }

  /**
   * Polls the unread count on an interval.
   *
   * Deliberately polls the count only, not the whole feed: it is a single
   * indexed COUNT, so it stays cheap even every 30s, and the full list is
   * fetched only when the user actually opens the dropdown.
   *
   * Real-time push (SSE or WebSocket) would be the next step if the delay
   * becomes noticeable, but polling avoids holding a connection per user.
   */
  startPolling(intervalMs = 30_000) {
    this.stopPolling();
    this.poller = timer(0, intervalMs)
      .pipe(
        switchMap(() =>
          this.http.get<ApiResponse<{ unread: number }>>(`${this.api}/unread-count`),
        ),
        map((r) => r.data.unread),
      )
      .subscribe({
        next: (n) => this.unread.set(n ?? 0),
        // Silent on failure — a dropped poll shouldn't surface an error banner.
        error: () => {},
      });
  }

  stopPolling() {
    this.poller?.unsubscribe();
    this.poller = undefined;
  }

  /** Marks specific notifications read, updating local state optimistically. */
  markRead(ids: number[]) {
    if (!ids.length) return;

    // Optimistic: the dropdown should respond instantly rather than waiting.
    const now = new Date().toISOString();
    this.items.update((list) =>
      list.map((n) => (ids.includes(n.id) && !n.read_at ? { ...n, read_at: now } : n)),
    );
    this.unread.update((n) => Math.max(0, n - ids.length));

    this.http
      .patch<ApiResponse<{ unread: number }>>(`${this.api}/read`, { ids })
      .subscribe({
        next: (r) => this.unread.set(r.data.unread),
        // Re-sync from the server if the optimistic update was wrong.
        error: () => this.load(),
      });
  }

  markAllRead() {
    const now = new Date().toISOString();
    this.items.update((list) => list.map((n) => (n.read_at ? n : { ...n, read_at: now })));
    this.unread.set(0);

    this.http.patch<ApiResponse<unknown>>(`${this.api}/read-all`, {}).subscribe({
      error: () => this.load(),
    });
  }

  dismiss(id: number) {
    const wasUnread = !this.items().find((n) => n.id === id)?.read_at;
    this.items.update((list) => list.filter((n) => n.id !== id));
    if (wasUnread) this.unread.update((n) => Math.max(0, n - 1));

    this.http.delete<ApiResponse<unknown>>(`${this.api}/${id}`).subscribe({
      error: () => this.load(),
    });
  }

  /** Material icon name for a notification type. */
  iconFor(n: AppNotification): string {
    const map: Record<string, string> = {
      invoice_submitted_for_approval: 'pending_actions',
      invoice_approved: 'check_circle',
      invoice_rejected: 'cancel',
      lhdn_validated: 'verified',
      lhdn_rejected: 'error',
      lhdn_pending: 'schedule',
      lhdn_cancelled: 'block',
      document_received: 'move_to_inbox',
      received_cancelled: 'block',
      adjustment_created: 'note_add',
      user_joined: 'person_add',
      ownership_transferred: 'admin_panel_settings',
      user_invited: 'mail',
      validation_failed: 'report_problem',
    };
    return map[n.type] ?? 'notifications';
  }

  /** "3m ago", "2h ago", "5d ago" — compact enough for a dropdown row. */
  timeAgo(iso: string): string {
    const then = new Date(iso).getTime();
    if (Number.isNaN(then)) return '';
    const secs = Math.max(0, Math.floor((Date.now() - then) / 1000));

    if (secs < 60) return 'just now';
    const mins = Math.floor(secs / 60);
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    if (days < 7) return `${days}d ago`;
    return new Date(iso).toLocaleDateString('en-MY', { day: '2-digit', month: 'short' });
  }
}