import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { TourService } from './tour.service';
import { AuthService } from '../services/auth.service';

/** First-time tours: shown once per user, narrowed to what the user may see. */
const setup = (role = 'admin', id = 7, onPage: (sel: string) => boolean = () => true) => {
  localStorage.clear();
  vi.restoreAllMocks();
  // Pretend the highlighted buttons are on the page (or only some of them).
  vi.spyOn(document, 'querySelector').mockImplementation(((sel: string) => (onPage(sel) ? document.body : null)) as any);
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [{ provide: AuthService, useValue: { currentUser: () => ({ id, role }) } }],
  });
  return TestBed.inject(TourService);
};

describe('TourService', () => {
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it('plays a tour the first time a page offers it, and not again', () => {
    vi.useFakeTimers();
    const t = setup();
    t.offer('dashboard');
    vi.advanceTimersByTime(800);
    expect(t.active()?.id).toBe('dashboard');

    t.end();
    t.offer('dashboard');
    vi.advanceTimersByTime(800);
    expect(t.active()).toBeNull();
    expect(t.pageTour()).toBe('dashboard');          // the ? button can still replay it
  });

  it('remembers tours per user', () => {
    const t = setup('admin', 1);
    t.start('dashboard');
    t.end();
    expect(t.hasSeen('dashboard')).toBe(true);
    const other = setup('admin', 2);
    localStorage.setItem('tour.seen.1', '["dashboard"]');
    expect(other.hasSeen('dashboard')).toBe(false);
  });

  it('shows the LHDN connection step to admins only', () => {
    const admin = setup('admin');
    admin.start('dashboard');
    expect(admin.active()!.steps.some((s) => s.title === 'Connect to LHDN first')).toBe(true);

    const staff = setup('staff');
    staff.start('dashboard');
    expect(staff.active()!.steps.some((s) => s.title === 'Connect to LHDN first')).toBe(false);
  });

  it('walks forward and back, and finishing marks it seen', () => {
    const t = setup();
    t.start('invoice-form');
    expect(t.index()).toBe(0);
    t.back();
    expect(t.index()).toBe(0);
    t.next();
    expect(t.index()).toBe(1);
    const last = t.active()!.steps.length - 1;
    while (t.index() < last) t.next();
    t.next();                                         // past the last step
    expect(t.active()).toBeNull();
    expect(t.hasSeen('invoice-form')).toBe(true);
  });

  it('explains a document once for each stage it reaches', () => {
    const t = setup();
    t.start('document-details:draft');
    expect(t.active()!.steps.length).toBeGreaterThan(5);   // the shared document steps
    t.end();
    expect(t.hasSeen('document-details:draft')).toBe(true);
    expect(t.hasSeen('document-details:validated')).toBe(false);
  });

  it('counts only the buttons that are on this page', () => {
    // A validated document: no Edit, Submit, Approve, Submit to LHDN or Cancel.
    const absent = ['edit', 'submit', 'approve', 'send', 'cancel'].map((b) => `[data-tour="${b}"]`);
    const t = setup('admin', 7, (sel) => !absent.includes(sel) && sel !== '[data-tour="lhdn-reject"]');
    t.start('document-details:validated');
    expect(t.active()!.steps.map((s) => s.title)).toEqual([
      'Where this document stands', 'Check LHDN Rules', 'LHDN Status', 'The 72-hour window', 'View PDF', 'Download',
    ]);
  });

  it('every step of every tour has a title and some words', async () => {
    const { TOURS } = await import('./tours');
    for (const [id, steps] of Object.entries(TOURS)) {
      expect(steps.length, id).toBeGreaterThan(0);
      for (const s of steps) expect(s.title && s.body.length > 20, id + ': ' + s.title).toBeTruthy();
    }
  });

  it('leaving the page closes the tour', () => {
    const t = setup();
    t.offer('invoice-upload');
    t.start('invoice-upload');
    t.onNavigate();
    expect(t.active()).toBeNull();
    expect(t.pageTour()).toBeNull();
  });
});
