// frontend/src/app/app.component.ts
import { Component, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router, RouterModule, NavigationEnd } from '@angular/router';
import { filter } from 'rxjs';
import { AuthService } from './core/services/auth.service';
import { PermissionsService } from './core/services/permissions.service';

const SHELL_ROUTES = [
  '/dashboard', '/invoices', '/credit-notes', '/debit-notes', '/refunds',
  '/pending-approvals', '/clients', '/profile', '/user-management',
];

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [CommonModule, RouterModule],
  templateUrl: './app.html',
  styleUrls: ['./app.css'],
})
export class App {
  // Plain boolean — HTML uses [class.sidebar-collapsed]="sidebarCollapsed" (no call needed)
  sidebarCollapsed = false;

  logoutConfirm = signal(false);
  processingLogout = signal(false);

  private currentRoute = signal('');

  readonly auth  = inject(AuthService);
  readonly perms = inject(PermissionsService);

  // ── User ─────────────────────────────────────────────────────
  currentUser = computed(() => this.auth.currentUser());

  isAdmin = computed(() =>
    ['admin', 'super_admin'].includes(this.currentUser()?.role ?? '')
  );

  initials = computed(() => {
    const name = this.currentUser()?.name ?? '';
    return name.split(' ').map(n => n[0]).slice(0, 2).join('').toUpperCase() || '?';
  });

  // ── Shell visibility ─────────────────────────────────────────
  showShell = computed(() => {
    const route = this.currentRoute();
    const user = this.currentUser();

    return !!user && SHELL_ROUTES.some(r => route.startsWith(r));
  });

  // ── Sidebar nav visibility — driven by permissions signal ────
  // can_view_history gates: Invoices, Credit Notes, Debit Notes, Refunds, Clients
  showInvoices = computed(() => this.isAdmin() || this.perms.canViewHistory());
  // can_approve_invoices gates: Pending Approvals
  showApprovals = computed(() => this.isAdmin() || this.perms.canApproveInvoices());
  // Admin role gates: Admin Panel
  showAdmin = computed(() => this.isAdmin() || this.perms.canManageUsers() || this.perms.canInviteUsers());

  constructor(private router: Router) {
    this.currentRoute.set(this.router.url);

    const user = this.auth.currentUser();
    if (user) {
      this.perms.loadFromRole(user.role);
    }

    this.router.events
      .pipe(filter(e => e instanceof NavigationEnd))
      .subscribe((e: any) => this.currentRoute.set(e.urlAfterRedirects));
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