// frontend/src/app/core/tour/tour.service.ts
// First-time guidance. A page calls offer('<tour id>') when it is on screen;
// the tour plays once per user (remembered in this browser) and the ? button
// in the top bar replays the tour of the page being shown.
import { Injectable, inject, signal } from '@angular/core';
import { AuthService } from '../services/auth.service';
import { TOURS, TourStep } from './tours';

/** Lets the tour open the sidebar (a drawer on phones) for sidebar steps. */
export interface TourNavHooks {
  show(group?: string): void;
  hide(): void;
}

@Injectable({ providedIn: 'root' })
export class TourService {
  private readonly auth = inject(AuthService);

  /** The tour being played, already narrowed to this user's steps. */
  readonly active = signal<{ id: string; steps: TourStep[] } | null>(null);
  readonly index = signal(0);
  /** 1 going forward, -1 going back: used to skip a step whose target is missing. */
  direction = 1;
  /** The tour of the page on screen, replayed by the ? button. */
  readonly pageTour = signal<string | null>(null);
  navHooks: TourNavHooks | null = null;

  private pending: ReturnType<typeof setTimeout> | null = null;

  /** Called by a page once it is on screen. Plays the tour the first time only. */
  offer(id: string) {
    this.pageTour.set(id);
    if (this.hasSeen(id) || this.active()) return;
    if (this.pending) clearTimeout(this.pending);
    // Let the page finish drawing before measuring what to highlight.
    this.pending = setTimeout(() => {
      this.pending = null;
      if (this.pageTour() === id && !this.hasSeen(id)) this.start(id);
    }, 700);
  }

  /** Plays a tour now, seen or not (the ? button). */
  start(id: string) {
    // "document-details:validated" uses the "document-details" steps, but is
    // remembered separately, so each stage of a document is explained once.
    const all = TOURS[id] ?? TOURS[id.split(':')[0]];
    if (!all || this.active()) return;
    const role = this.auth.currentUser()?.role ?? '';
    const ctx = { isAdmin: ['admin', 'super_admin'].includes(role) };
    // Leave out steps whose button is not on this page (another status, no
    // permission), so "2 of 6" counts only what the user will actually see.
    // A link inside a closed sidebar section is not drawn yet: look for its section.
    const onPage = (s: TourStep) => {
      if (!s.target || typeof document === 'undefined') return true;
      const sel = typeof s.nav === 'string' ? `[data-tour="group-${s.nav}"]` : s.target;
      return !!document.querySelector(sel);
    };
    const steps = all.filter((s) => (!s.when || s.when(ctx)) && onPage(s));
    if (!steps.length) return;
    this.direction = 1;
    this.index.set(0);
    this.active.set({ id, steps });
  }

  next() {
    const a = this.active();
    if (!a) return;
    this.direction = 1;
    if (this.index() >= a.steps.length - 1) this.end();
    else this.index.update((i) => i + 1);
  }

  back() {
    if (this.index() === 0) return;
    this.direction = -1;
    this.index.update((i) => i - 1);
  }

  /** Finished or skipped: either way it is not shown again by itself. */
  end() {
    const a = this.active();
    if (!a) return;
    this.markSeen(a.id);
    this.active.set(null);
    this.navHooks?.hide();
  }

  /** A new page: drop the old page's tour (and any tour still playing). */
  onNavigate() {
    if (this.pending) clearTimeout(this.pending);
    this.pending = null;
    this.pageTour.set(null);
    if (this.active()) this.end();
  }

  // ── Which tours this user has seen, kept in this browser ────────────────
  private key(): string {
    return 'tour.seen.' + (this.auth.currentUser()?.id ?? 'anon');
  }

  private seenList(): string[] {
    try {
      return JSON.parse(localStorage.getItem(this.key()) || '[]');
    } catch {
      return [];
    }
  }

  hasSeen(id: string): boolean {
    return this.seenList().includes(id);
  }

  private markSeen(id: string) {
    try {
      const seen = this.seenList();
      if (!seen.includes(id)) localStorage.setItem(this.key(), JSON.stringify([...seen, id]));
    } catch {
      /* private mode: the tour may show again next time */
    }
  }
}
