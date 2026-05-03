// frontend/src/app/core/services/permissions.service.ts
import { Injectable, signal, computed, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable, tap } from 'rxjs';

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
  private readonly apiUrl = 'http://localhost:5001/api/auth';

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
      this.fetchMe().subscribe();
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

  can(flag: keyof Permissions): boolean {
    return this.permissions()?.[flag] === true;
  }

  canAny(flags: Array<keyof Permissions>): boolean {
    return flags.some(f => this.can(f));
  }

  canAll(flags: Array<keyof Permissions>): boolean {
    return flags.every(f => this.can(f));
  }

  clear() { this.permissions.set(null); }
}