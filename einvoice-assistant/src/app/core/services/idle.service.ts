import { Injectable, NgZone, PLATFORM_ID, effect, inject, signal } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { AuthService } from './auth.service';

/**
 * Signs the user out after a period without activity.
 *
 * Activity in any open tab counts: the time of the last activity is kept in
 * localStorage, so a user working in one tab is not signed out by another.
 * A warning with a countdown appears shortly before the timeout; any
 * activity, or "Stay signed in", resets it.
 */
@Injectable({ providedIn: 'root' })
export class IdleService {
  /** Minutes without activity before sign-out. */
  static readonly TIMEOUT_MIN = 30;
  /** Seconds of warning before sign-out. */
  static readonly WARNING_SEC = 120;

  private static readonly KEY = 'lastActivity';
  private static readonly EVENTS = ['mousedown', 'keydown', 'scroll', 'touchstart', 'wheel', 'mousemove'];

  private readonly auth = inject(AuthService);
  private readonly zone = inject(NgZone);
  private readonly isBrowser = isPlatformBrowser(inject(PLATFORM_ID));

  /** Seconds left before sign-out while the warning is showing, otherwise null. */
  readonly secondsLeft = signal<number | null>(null);

  private timer: ReturnType<typeof setInterval> | null = null;
  private lastWrite = 0;
  private readonly onActivity = () => this.touch();

  constructor() {
    if (!this.isBrowser) return;
    // Watch only while somebody is signed in.
    effect(() => (this.auth.currentUser() ? this.start() : this.stop()));
  }

  /** Records activity. While the warning is up only the button resets it. */
  touch(force = false) {
    if (this.secondsLeft() !== null && !force) return;
    const now = Date.now();
    if (!force && now - this.lastWrite < 5000) return; // mousemove fires constantly
    this.lastWrite = now;
    try { localStorage.setItem(IdleService.KEY, String(now)); } catch { /* storage off */ }
    if (force) this.secondsLeft.set(null);
  }

  staySignedIn() {
    this.touch(true);
  }

  private start() {
    if (this.timer) return;
    this.touch(true);
    this.zone.runOutsideAngular(() => {
      IdleService.EVENTS.forEach((e) => window.addEventListener(e, this.onActivity, { passive: true }));
      this.timer = setInterval(() => this.zone.run(() => this.check()), 1000);
    });
  }

  private stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    IdleService.EVENTS.forEach((e) => window.removeEventListener(e, this.onActivity));
    this.secondsLeft.set(null);
  }

  private lastActivity(): number {
    try {
      const v = Number(localStorage.getItem(IdleService.KEY));
      return v > 0 ? v : Date.now();
    } catch {
      return this.lastWrite || Date.now();
    }
  }

  private check() {
    const idleMs = Date.now() - this.lastActivity();
    const left = Math.ceil((IdleService.TIMEOUT_MIN * 60_000 - idleMs) / 1000);
    if (left <= 0) {
      this.stop();
      this.auth.logout(`You were signed out after ${IdleService.TIMEOUT_MIN} minutes without activity. Sign in again to continue.`);
    } else if (left <= IdleService.WARNING_SEC) {
      this.secondsLeft.set(left);
    } else if (this.secondsLeft() !== null) {
      this.secondsLeft.set(null); // activity in another tab
    }
  }
}
