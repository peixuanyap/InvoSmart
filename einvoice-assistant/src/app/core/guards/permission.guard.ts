import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { PermissionsService, Permissions } from '../services/permissions.service';
import { AuthService } from '../services/auth.service';

// ── Single permission guard ───────────────────────────────────
// Usage in routes: canActivate: [authGuard, permission('can_approve_invoices')]
export const permission = (flag: keyof Permissions): CanActivateFn => {
  return () => {
    const perms  = inject(PermissionsService);
    const auth   = inject(AuthService);
    const router = inject(Router);

    if (!auth.isLoggedIn()) { router.navigate(['/login']); return false; }

    if (perms.can(flag)) return true;

    // Redirect to dashboard with a reason in state so page can show a message
    router.navigate(['/dashboard'], { state: { permissionDenied: true, required: flag } });
    return false;
  };
};

// ── Any-of guard ──────────────────────────────────────────────
// canActivate: [authGuard, permissionAny(['can_upload', 'can_view_history'])]
export const permissionAny = (flags: Array<keyof Permissions>): CanActivateFn => {
  return () => {
    const perms  = inject(PermissionsService);
    const auth   = inject(AuthService);
    const router = inject(Router);

    if (!auth.isLoggedIn()) { router.navigate(['/login']); return false; }

    if (perms.canAny(flags)) return true;

    router.navigate(['/dashboard'], { state: { permissionDenied: true } });
    return false;
  };
};

// ── All-of guard ──────────────────────────────────────────────
export const permissionAll = (flags: Array<keyof Permissions>): CanActivateFn => {
  return () => {
    const perms  = inject(PermissionsService);
    const auth   = inject(AuthService);
    const router = inject(Router);

    if (!auth.isLoggedIn()) { router.navigate(['/login']); return false; }

    if (perms.canAll(flags)) return true;

    router.navigate(['/dashboard'], { state: { permissionDenied: true } });
    return false;
  };
};