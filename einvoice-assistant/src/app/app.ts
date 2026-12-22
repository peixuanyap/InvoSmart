// frontend/src/app/app.component.ts
import { Component, computed, inject, OnInit, OnDestroy, signal, HostListener, effect, untracked } from '@angular/core';
import { LhdnStatusService, lhdnMessage } from './core/lhdn-status/lhdn-status.service';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, RouterModule, NavigationEnd, NavigationStart } from '@angular/router';
import { filter, Subject, debounceTime, distinctUntilChanged, switchMap, of } from 'rxjs';
import { AuthService } from './core/services/auth.service';
import { IdleService } from './core/services/idle.service';
import { PermissionsService } from './core/services/permissions.service';
import { InvoiceService, SearchResult } from './core/services/invoice.service';
import { NotificationService, AppNotification } from './core/services/notification.service';
import { documentRoute, typeLabel as docTypeLabel } from './core/services/document-route';
import { TourService } from './core/tour/tour.service';
import { DocumentChanges } from './core/interceptors/document-changes.interceptor';
import { ConsolidationService } from './core/services/consolidation.service';
import { TourComponent } from './core/tour/tour.component';

/** One link in the sidebar. `show` hides it from users without the permission. */
interface NavLink {
  kind: 'link';
  path: string;
  label: string;
  icon: string;
  badge?: () => number;
  amber?: boolean;
}

/** A collapsible section of the sidebar with indented links under it. */
interface NavGroup {
  kind: 'group';
  id: string;
  label: string;
  icon: string;
  children: NavLink[];
}

type NavEntry = NavLink | NavGroup;

const NAV_GROUPS_KEY = 'nav.openGroups';

const SHELL_ROUTES = [
  '/dashboard',
  '/invoices',
  '/my-invoices',
  '/credit-notes',
  '/debit-notes',
  '/refunds',
  '/pending-approvals',
  '/clients',
  '/profile',
  '/user-management',
  '/consolidated',
  '/received',
];

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [CommonModule, RouterModule, FormsModule, TourComponent],
  templateUrl: './app.html',
  styleUrls: ['./app.css'],
})
export class App implements OnInit, OnDestroy {
  // Plain boolean — HTML uses [class.sidebar-collapsed]="sidebarCollapsed" (no call needed)
  sidebarCollapsed = false;
  /** Phones and small tablets: the sidebar slides in over the page. */
  mobileNavOpen = signal(false);

  /** The menu button: slide-in sidebar on small screens, collapse on desktop. */
  toggleNav() {
    if (window.matchMedia('(max-width: 900px)').matches) {
      this.sidebarCollapsed = false;
      this.mobileNavOpen.update((v) => !v);
    } else {
      this.sidebarCollapsed = !this.sidebarCollapsed;
    }
  }

  logoutConfirm = signal(false);
  processingLogout = signal(false);

  private currentRoute = signal('');

  readonly auth = inject(AuthService);
  readonly perms = inject(PermissionsService);
  readonly idle = inject(IdleService);

  idleTime(s: number) {
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }
  private readonly invoiceSvc = inject(InvoiceService);
  private readonly consolidationSvc = inject(ConsolidationService);
  private readonly docChanges = inject(DocumentChanges);
  private badgeTimer: ReturnType<typeof setTimeout> | null = null;

  // ── Sidebar badge counts (real data) ─────────────────────────
  invoiceCount = signal(0);
  creditNoteCount = signal(0);
  debitNoteCount = signal(0);
  refundCount = signal(0);
  pendingCount = signal(0);
  myInvoiceCount = signal(0); // For "My Invoices" badge
  consolidatedCount = signal(0);

  ngOnInit() {
    // Fetch stats when user is logged in
    if (this.auth.currentUser()) {
      this.refreshBadges();
      this.notifSvc.startPolling();
    }

    // Search-as-you-type. debounceTime keeps one request per pause rather than
    // one per keystroke; switchMap cancels a slow in-flight request when a
    // newer term arrives, so results can never arrive out of order.
    this.searchTerm$
      .pipe(
        debounceTime(250),
        distinctUntilChanged(),
        switchMap((q) => {
          const term = q.trim();
          if (term.length < 2) {
            this.searchResults.set([]);
            this.searching.set(false);
            return of(null);
          }
          this.searching.set(true);
          return this.invoiceSvc.search(term, 8);
        }),
      )
      .subscribe({
        next: (res) => {
          if (res) {
            this.searchResults.set(res.results);
            this.searchOpen.set(true);
          }
          this.searching.set(false);
        },
        error: () => this.searching.set(false),
      });
  }

  ngOnDestroy() {
    this.notifSvc.stopPolling();
  }

  // ── Global search ─────────────────────────────────────────────
  private readonly searchTerm$ = new Subject<string>();
  searchQuery = '';
  searchResults = signal<SearchResult[]>([]);
  searchOpen = signal(false);
  searching = signal(false);

  onSearchInput(value: string) {
    this.searchQuery = value;
    this.searchTerm$.next(value);
  }

  openSearchResult(r: SearchResult) {
    // Each adjustment type has its own route (/credit-notes, /debit-notes,
    // /refunds) — there is no /adjustments path, which is why this used to
    // fall through to the dashboard for every credit and debit note.
    this.router.navigate(documentRoute(r.type_code, r.id));
    this.clearSearch();
  }

  clearSearch() {
    this.searchQuery = '';
    this.searchResults.set([]);
    this.searchOpen.set(false);
  }

  /** Short label for the document type, used in the result rows. */
  typeLabel(code: string): string {
    return docTypeLabel(code);
  }

  money(n: number, cur = 'MYR') {
    return `${cur} ${Number(n || 0).toLocaleString('en-MY', { minimumFractionDigits: 2 })}`;
  }

  // ── Notifications ───────────────────────────────────────────
  readonly notifSvc = inject(NotificationService);
  notifOpen = signal(false);

  toggleNotifications() {
    const opening = !this.notifOpen();
    this.notifOpen.set(opening);
    // Only fetch the full list when the panel is actually opened — the badge
    // count is kept current by the poller.
    if (opening) this.notifSvc.load();
  }

  openNotification(n: AppNotification) {
    if (!n.read_at) this.notifSvc.markRead([n.id]);
    if (n.link) this.router.navigateByUrl(n.link);
    this.notifOpen.set(false);
  }

  /** Closes the search and notification panels when clicking outside them. */
  @HostListener('document:click', ['$event'])
  onDocumentClick(event: Event) {
    const t = event.target as HTMLElement;
    if (!t.closest('.topbar-search')) this.searchOpen.set(false);
    if (!t.closest('.notif-wrap')) this.notifOpen.set(false);
  }

  refreshBadges() {
    const fetch = (params: any, s: ReturnType<typeof signal<number>>) =>
      this.invoiceSvc.getInvoices({ ...params, limit: 1 }).subscribe({
        next: (res) => s.set(res.total),
        error: () => {},
      });

    // Company-wide counts need history access; everyone gets My Documents.
    if (this.showInvoices()) {
      fetch({ typeCode: '01', includeSelfBilled: true }, this.invoiceCount);
      fetch({ typeCode: '02', includeSelfBilled: true }, this.creditNoteCount);
      fetch({ typeCode: '03', includeSelfBilled: true }, this.debitNoteCount);
      fetch({ typeCode: '04', includeSelfBilled: true }, this.refundCount);
      fetch({ status: 'pending' }, this.pendingCount);
      this.consolidationSvc.list().subscribe({
        next: (batches) => this.consolidatedCount.set(batches.length),
        error: () => {},
      });
    }
    fetch({ createdByMe: true }, this.myInvoiceCount);
  }

  // ── User ─────────────────────────────────────────────────────
  currentUser = computed(() => this.auth.currentUser());

  isAdmin = computed(() => ['admin', 'super_admin'].includes(this.currentUser()?.role ?? ''));

  initials = computed(() => {
    const name = this.currentUser()?.name ?? '';
    return (
      name
        .split(' ')
        .map((n) => n[0])
        .slice(0, 2)
        .join('')
        .toUpperCase() || '?'
    );
  });

  // ── Sidebar tree ─────────────────────────────────────────────
  // Top level keeps what people open every day; the document lists and the
  // account pages fold into sections, so the bar stays short. Links the user
  // has no permission for are left out, and an empty section is dropped.
  navTree = computed<NavEntry[]>(() => {
    const docs = this.showInvoices();
    const link = (path: string, label: string, icon: string, extra: Partial<NavLink> = {}): NavLink => ({
      kind: 'link', path, label, icon, ...extra,
    });
    const entries: (NavEntry | false)[] = [
      link('/dashboard', 'Dashboard', 'dashboard'),
      link('/my-invoices', 'My Documents', 'assignment_ind', { badge: this.myInvoiceCount }),
      this.showApprovals() &&
        link('/pending-approvals', 'Pending Approvals', 'pending_actions', { badge: this.pendingCount, amber: true }),
      docs && {
        kind: 'group', id: 'documents', label: 'e-Invoices', icon: 'receipt_long',
        children: [
          link('/invoices', 'Invoices', 'receipt_long', { badge: this.invoiceCount }),
          link('/credit-notes', 'Credit Notes', 'note_alt', { badge: this.creditNoteCount }),
          link('/debit-notes', 'Debit Notes', 'request_quote', { badge: this.debitNoteCount }),
          link('/refunds', 'Refunds', 'currency_exchange', { badge: this.refundCount }),
          link('/consolidated', 'Consolidated', 'point_of_sale', { badge: this.consolidatedCount }),
          link('/received', 'Received', 'move_to_inbox'),
        ],
      },
      docs && link('/clients', 'Clients', 'people'),
      {
        kind: 'group', id: 'settings', label: 'Settings', icon: 'settings',
        children: [
          link('/profile', 'Profile', 'person'),
          ...(this.showAdmin() ? [link('/user-management', 'Admin Panel', 'manage_accounts')] : []),
        ],
      },
    ];
    return entries.filter((e): e is NavEntry => !!e && (e.kind === 'link' || e.children.length > 0));
  });

  /** Which sections are expanded. Remembered per browser. */
  openGroups = signal<Record<string, boolean>>(this.readOpenGroups());

  isGroupOpen(id: string): boolean {
    return !!this.openGroups()[id];
  }

  groupActive(g: NavGroup): boolean {
    return g.children.some((c) => this.isActive(c.path));
  }

  toggleGroup(g: NavGroup) {
    // In the icon-only bar there is no room for the links, so a click on a
    // section widens the bar and opens it.
    if (this.sidebarCollapsed) {
      this.sidebarCollapsed = false;
      this.setGroupOpen(g.id, true);
      return;
    }
    this.setGroupOpen(g.id, !this.isGroupOpen(g.id));
  }

  private setGroupOpen(id: string, open: boolean) {
    this.openGroups.update((m) => ({ ...m, [id]: open }));
    try {
      localStorage.setItem(NAV_GROUPS_KEY, JSON.stringify(this.openGroups()));
    } catch {
      /* private mode: the state just isn't remembered */
    }
  }

  private readOpenGroups(): Record<string, boolean> {
    try {
      return JSON.parse(localStorage.getItem(NAV_GROUPS_KEY) || '') || { documents: true };
    } catch {
      return { documents: true };
    }
  }

  /** Opens the section holding the current page, so its link is visible. */
  private openGroupForRoute() {
    for (const e of this.navTree()) {
      if (e.kind === 'group' && this.groupActive(e) && !this.isGroupOpen(e.id)) {
        this.setGroupOpen(e.id, true);
      }
    }
  }

  // ── Shell visibility ─────────────────────────────────────────
  showShell = computed(() => {
    const route = this.currentRoute();
    const user = this.currentUser();

    return !!user && SHELL_ROUTES.some((r) => route.startsWith(r));
  });

  // ── Sidebar nav visibility — driven by permissions signal ────
  // can_view_history gates: Invoices, Credit Notes, Debit Notes, Refunds, Clients
  showInvoices = computed(() => this.isAdmin() || this.perms.canViewHistory());
  // can_approve_invoices gates: Pending Approvals
  showApprovals = computed(() => this.isAdmin() || this.perms.canApproveInvoices());
  // Admin role gates: Admin Panel
  showAdmin = computed(
    () => this.isAdmin() || this.perms.canManageUsers() || this.perms.canInviteUsers(),
  );

  // ── First-time tour ──────────────────────────────────────────
  readonly tour = inject(TourService);

  /** The ? button (shown only on pages that have tips): replays this page's tips. */
  replayTour() {
    this.notifOpen.set(false);
    this.searchOpen.set(false);
    const id = this.tour.pageTour();
    if (id) this.tour.start(id);
  }

  // ── MyInvois connection reminder ─────────────────────────────
  readonly lhdnStatus = inject(LhdnStatusService);
  /** The bar above every page while the company is not connected (hidden for this visit by "Not now"). */
  lhdnBarText = computed(() => lhdnMessage(this.lhdnStatus.status(), 'add clients with their own TIN or send e-Invoices to LHDN'));
  showLhdnBar = computed(() => !!this.lhdnBarText());
  isOnConnectPage = computed(() => this.currentRoute().startsWith('/profile'));

  /**
   * The owner's one-time welcome, at the first visit after registering while
   * the company is not connected (and not over the first-time tour).
   */
  private welcomeKey = computed(() => `invosmart.connectWelcome.${this.currentUser()?.company_id ?? ''}`);
  private welcomeDone = signal(false);
  showConnectWelcome = computed(() => {
    const s = this.lhdnStatus.status();
    if (!s || s.state !== 'missing' || !s.isOwner || this.tour.active() || this.welcomeDone()) return false;
    if (!this.showShell() || this.isOnConnectPage()) return false;
    try { return typeof localStorage !== 'undefined' && localStorage.getItem(this.welcomeKey()) !== '1'; } catch { return false; }
  });
  closeConnectWelcome(connect: boolean) {
    try { localStorage.setItem(this.welcomeKey(), '1'); } catch { /* private mode: shown again next visit */ }
    this.welcomeDone.set(true);
    if (connect) this.router.navigate(['/profile'], { queryParams: { section: 'lhdn' } });
  }

  constructor(private router: Router) {
    // A document was created, changed, sent, approved or rejected: update the
    // counts now (several changes in a row are counted once).
    effect(() => {
      if (!this.docChanges.version()) return;
      untracked(() => {
        if (this.badgeTimer) clearTimeout(this.badgeTimer);
        this.badgeTimer = setTimeout(() => { if (this.currentUser()) this.refreshBadges(); }, 300);
      });
    });
    this.currentRoute.set(this.router.url);

    // The company's MyInvois connection: loaded for whoever signs in, cleared on sign-out.
    effect(() => {
      const companyId = this.currentUser()?.company_id;
      untracked(() => (companyId ? this.lhdnStatus.load() : this.lhdnStatus.clear()));
    });

    // Sidebar steps of the tour: open the drawer (phones) or widen the bar,
    // and the section the step points into.
    this.tour.navHooks = {
      show: (group?: string) => {
        if (window.matchMedia('(max-width: 900px)').matches) this.mobileNavOpen.set(true);
        else this.sidebarCollapsed = false;
        if (group) this.setGroupOpen(group, true);
      },
      hide: () => this.mobileNavOpen.set(false),
    };
    this.router.events.pipe(filter((e) => e instanceof NavigationStart)).subscribe(() => this.tour.onNavigate());

    const user = this.auth.currentUser();
    if (user) {
      this.perms.loadFromRole(user.role);
    }

    this.router.events.pipe(filter((e) => e instanceof NavigationEnd)).subscribe((e: any) => {
      this.currentRoute.set(e.urlAfterRedirects);
      this.mobileNavOpen.set(false);
      this.openGroupForRoute();
      if (this.currentUser()) this.refreshBadges();
    });
  }

  isActive(path: string): boolean {
    return this.currentRoute().startsWith(path);
  }

  navigate(path: string) {
    this.router.navigate([path]);
  }

  openLogoutConfirm() {
    this.logoutConfirm.set(true);
  }

  closeConfirm() {
    this.logoutConfirm.set(false);
  }

  confirmLogout() {
    this.processingLogout.set(true);

    setTimeout(() => {
      this.perms.clear();
      this.auth.logout();

      this.processingLogout.set(false);
      this.logoutConfirm.set(false);
    }, 400);
  }
}