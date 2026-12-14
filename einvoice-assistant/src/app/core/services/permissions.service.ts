// frontend/src/app/core/services/permissions.service.ts
import { Injectable, signal, computed, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable, catchError, map, of, shareReplay, tap } from 'rxjs';

export interface Permissions {
  can_upload: boolean;
  can_view_history: boolean;
  can_export: boolean;
  can_invite_users: boolean;
  can_manage_users: boolean;
  can_manage_companies: boolean;
  can_approve_invoices: boolean;
}

const ADMIN_PERMISSIONS: Permissions = {
  can_upload: true, can_view_history: true, can_export: true,
  can_invite_users: true, can_manage_users: true,
  can_manage_companies: true, can_approve_invoices: true,
};

const NO_PERMISSIONS: Permissions = {
  can_upload: false, can_view_history: false, can_export: false,
  can_invite_users: false, can_manage_users: false,
  can_manage_companies: false, can_approve_invoices: false,
};

@Injectable({ providedIn: 'root' })
export class PermissionsService {
  private readonly http   = inject(HttpClient);
  private readonly apiUrl = '/api/auth';

  permissions = signal<Permissions | null>(null);

  canUpload = computed(() => this.permissions()?.can_upload ?? false);
  canViewHistory = computed(() => this.permissions()?.can_view_history ?? false);
  canExport = computed(() => this.permissions()?.can_export ?? false);
  canInviteUsers = computed(() => this.permissions()?.can_invite_users ?? false);
  canManageUsers = computed(() => this.permissions()?.can_manage_users ?? false);
  canManageCompanies = computed(() => this.permissions()?.can_manage_companies ?? false);
  canApproveInvoices = computed(() => this.permissions()?.can_approve_invoices ?? false);

  loadFromRole(role: string, permsFromServer?: Permissions) {
    if (role === 'admin' || role === 'super_admin') {
      this.permissions.set(ADMIN_PERMISSIONS);
    } else if (permsFromServer) {
      this.permissions.set(permsFromServer);
    } else {
      // FIX Bug 7: was `this.fetchMe()` with no .subscribe() — Observable never executed
      this.ensureLoaded().subscribe();
    }
  }

  fetchMe(): Observable<any> {
    return this.http.get<any>(`${this.apiUrl}/me`).pipe(
      tap(user => {
        if (user.role === 'admin' || user.role === 'super_admin') {
          this.permissions.set(ADMIN_PERMISSIONS);
        } else if (user.can_upload !== undefined) {
          this.permissions.set({
            can_upload: user.can_upload,
            can_view_history: user.can_view_history,
            can_export: user.can_export,
            can_invite_users: user.can_invite_users,
            can_manage_users: user.can_manage_users,
            can_manage_companies: user.can_manage_companies,
            can_approve_invoices: user.can_approve_invoices,
          });
        } else {
          this.permissions.set(NO_PERMISSIONS);
        }
      })
    );
  }

  /** The /me request while it runs, so guards and pages share one call. */
  private loading$: Observable<Permissions | null> | null = null;

  /**
   * The permissions, waiting for them when they are not known yet. A staff
   * user's permissions come from the server after a page load, so a guard
   * checking at once (a refresh, a new tab, a link) would see none and send
   * them to the dashboard.
   */
  ensureLoaded(role?: string): Observable<Permissions | null> {
    const known = this.permissions();
    if (known) return of(known);
    if (role === 'admin' || role === 'super_admin') {
      this.permissions.set(ADMIN_PERMISSIONS);
      return of(ADMIN_PERMISSIONS);
    }
    this.loading$ ??= this.fetchMe().pipe(
      map(() => this.permissions()),
      catchError(() => of(null)),
      tap(() => (this.loading$ = null)),
      shareReplay(1),
    );
    return this.loading$;
  }

  can(flag: keyof Permissions): boolean {
    return this.permissions()?.[flag] === true;
  }

  canAny(flags: Array<keyof Permissions>): boolean {
    return flags.some(f => this.can(f));
  }

  canAll(flags: Array<keyof Permissions>): boolean {
    return flags.every(f => this.can(f));
  }

  clear() { this.permissions.set(null); this.loading$ = null; }
}