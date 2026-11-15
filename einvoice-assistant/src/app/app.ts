// frontend/src/app/app.component.ts
import { Component, computed, inject, OnInit, OnDestroy, signal, HostListener } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, RouterModule, NavigationEnd } from '@angular/router';
import { filter, Subject, debounceTime, distinctUntilChanged, switchMap, of } from 'rxjs';
import { AuthService } from './core/services/auth.service';
import { PermissionsService } from './core/services/permissions.service';
import { InvoiceService, SearchResult } from './core/services/invoice.service';
import { NotificationService, AppNotification } from './core/services/notification.service';
import { documentRoute, typeLabel as docTypeLabel } from './core/services/document-route';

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
  '/ai-assistant',
  '/consolidated',
  '/received',
];

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [CommonModule, RouterModule, FormsModule],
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
  private readonly invoiceSvc = inject(InvoiceService);

  // ── Sidebar badge counts (real data) ─────────────────────────
  invoiceCount = signal(0);
  creditNoteCount = signal(0);
  debitNoteCount = signal(0);
  refundCount = signal(0);
  pendingCount = signal(0);
  myInvoiceCount = signal(0); // For "My Invoices" badge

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

  constructor(private router: Router) {
    this.currentRoute.set(this.router.url);

    const user = this.auth.currentUser();
    if (user) {
      this.perms.loadFromRole(user.role);
    }

    this.router.events.pipe(filter((e) => e instanceof NavigationEnd)).subscribe((e: any) => {
      this.currentRoute.set(e.urlAfterRedirects);
      this.mobileNavOpen.set(false);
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