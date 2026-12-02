// frontend/src/app/core/tour/tour.component.ts
// Draws the tour: the page dimmed, a spotlight on one element, and a card
// beside it. Placed once in app.html, above everything else.
import { Component, ElementRef, HostListener, NgZone, effect, inject, signal, viewChild } from '@angular/core';
import { TourService } from './tour.service';

interface Box { x: number; y: number; w: number; h: number; }

const PAD = 6;          // space between the element and the spotlight edge
const GAP = 14;         // space between the spotlight and the card
const EDGE = 12;        // closest the card comes to the window edge

@Component({
  selector: 'app-tour',
  standalone: true,
  templateUrl: './tour.component.html',
  styleUrls: ['./tour.component.css'],
})
export class TourComponent {
  readonly tour = inject(TourService);
  private readonly zone = inject(NgZone);
  private readonly card = viewChild<ElementRef<HTMLElement>>('card');

  /** The spotlight; null for a centred card. */
  spot = signal<Box | null>(null);
  cardPos = signal<{ left: number; top: number } | null>(null);
  ready = signal(false);

  private el: HTMLElement | null = null;
  /** Sidebar steps put the card beside the bar, not over the links under it. */
  private besideFirst = false;
  private navOpen = false;
  private run = 0;

  constructor() {
    // The page scrolls inside .page-content, not the window: listen in the capture phase.
    document.addEventListener('scroll', () => this.onViewportChange(), { capture: true, passive: true });
    effect(() => {
      const a = this.tour.active();
      const i = this.tour.index();
      if (a) this.show(a.steps[i], ++this.run);
      else { this.el = null; this.navOpen = false; this.ready.set(false); }
    });
  }

  step() {
    const a = this.tour.active();
    return a ? a.steps[this.tour.index()] : null;
  }

  /** "2 of 9", not counting the welcome card. */
  progress(): string {
    const a = this.tour.active();
    if (!a) return '';
    const first = a.steps[0].target ? 0 : 1;
    const n = a.steps.length - first;
    const i = this.tour.index() - first + 1;
    return n > 1 && i > 0 ? `${i} of ${n}` : '';
  }

  isWelcome(): boolean {
    return this.tour.index() === 0 && !this.step()?.target && (this.tour.active()?.steps.length ?? 0) > 1;
  }

  isLast(): boolean {
    const a = this.tour.active();
    return !!a && this.tour.index() === a.steps.length - 1;
  }

  private async show(step: { target?: string; nav?: true | string }, run: number) {
    this.ready.set(false);
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

    if (step.nav) {
      this.tour.navHooks?.show(typeof step.nav === 'string' ? step.nav : undefined);
      this.navOpen = true;
      await wait(340);                       // the drawer slides in on phones
    } else if (this.navOpen) {
      this.tour.navHooks?.hide();
      this.navOpen = false;
      await wait(260);
    }
    if (run !== this.run) return;

    if (!step.target) {
      this.el = null;
      this.spot.set(null);
      this.cardPos.set(null);
      this.ready.set(true);
      this.focusCard();
      return;
    }

    const el = document.querySelector<HTMLElement>(step.target);
    const r = el?.getBoundingClientRect();
    if (!el || !r || r.width === 0 || r.height === 0) {
      // Not on this page for this user (no permission, hidden on a phone): skip it.
      if (this.tour.direction < 0 && this.tour.index() > 0) this.tour.back();
      else this.tour.next();
      return;
    }
    this.el = el;
    this.besideFirst = !!step.nav;
    el.scrollIntoView({ block: 'center', inline: 'nearest' });
    await wait(60);
    if (run !== this.run) return;
    this.place();
    this.ready.set(true);
    this.focusCard();
  }

  /** Measures the element and puts the card below it, above it, or beside it. */
  private place() {
    if (!this.el) return;
    const r = this.el.getBoundingClientRect();
    const vw = window.innerWidth, vh = window.innerHeight;
    // A very tall element (a whole card) is spotlit only as far as the window shows.
    const top = Math.max(r.top, 4), bottom = Math.min(r.bottom, vh - 4);
    const s: Box = { x: r.left - PAD, y: top - PAD, w: r.width + PAD * 2, h: bottom - top + PAD * 2 };
    this.spot.set(s);

    const cw = Math.min(340, vw - EDGE * 2);
    const ch = this.card()?.nativeElement.offsetHeight || 190;
    const clampX = (x: number) => Math.min(Math.max(x, EDGE), vw - cw - EDGE);
    const clampY = (y: number) => Math.min(Math.max(y, EDGE), vh - ch - EDGE);
    let pos: { left: number; top: number };
    if (this.besideFirst && s.x + s.w + GAP + cw <= vw - EDGE) {
      pos = { left: s.x + s.w + GAP, top: clampY(s.y + s.h / 2 - 28) };       // beside the sidebar
    } else if (s.y + s.h + GAP + ch <= vh - EDGE) {
      pos = { left: clampX(s.x), top: s.y + s.h + GAP };                        // below
    } else if (s.y - GAP - ch >= EDGE) {
      pos = { left: clampX(s.x), top: s.y - GAP - ch };                         // above
    } else if (s.x + s.w + GAP + cw <= vw - EDGE) {
      pos = { left: s.x + s.w + GAP, top: clampY(s.y) };                        // right
    } else if (s.x - GAP - cw >= EDGE) {
      pos = { left: s.x - GAP - cw, top: clampY(s.y) };                         // left
    } else {
      pos = { left: clampX((vw - cw) / 2), top: vh - ch - EDGE };              // over it, at the bottom
    }
    this.cardPos.set(pos);
  }

  private focusCard() {
    // After the card has its final size, measure again and move focus to it.
    setTimeout(() => {
      if (this.el) this.place();
      this.card()?.nativeElement.focus({ preventScroll: true });
    }, 0);
  }

  @HostListener('window:resize')
  onViewportChange() {
    if (this.tour.active() && this.el) this.place();
  }

  @HostListener('document:keydown', ['$event'])
  onKey(e: KeyboardEvent) {
    if (!this.tour.active()) return;
    if (e.key === 'Escape') this.tour.end();
    else if (e.key === 'ArrowRight') this.tour.next();
    else if (e.key === 'ArrowLeft') this.tour.back();
    else return;
    e.preventDefault();
  }
}
