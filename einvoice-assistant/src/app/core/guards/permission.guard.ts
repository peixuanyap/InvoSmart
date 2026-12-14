import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { map } from 'rxjs';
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

    // Wait for the permissions when the page was opened directly (refresh,
    // new tab, link): until they arrive, a staff user would look powerless.
    return perms.ensureLoaded(auth.currentUser()?.role).pipe(map(() => {
      if (perms.can(flag)) return true;
      // Redirect to dashboard with a reason in state so page can show a message
      return router.createUrlTree(['/dashboard']);
    }));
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

    return perms.ensureLoaded(auth.currentUser()?.role).pipe(map(() =>
      perms.canAny(flags) ? true : router.createUrlTree(['/dashboard'])));
  };
};

// ── All-of guard ──────────────────────────────────────────────
export const permissionAll = (flags: Array<keyof Permissions>): CanActivateFn => {
  return () => {
    const perms  = inject(PermissionsService);
    const auth   = inject(AuthService);
    const router = inject(Router);

    if (!auth.isLoggedIn()) { router.navigate(['/login']); return false; }

    return perms.ensureLoaded(auth.currentUser()?.role).pipe(map(() =>
      perms.canAll(flags) ? true : router.createUrlTree(['/dashboard'])));
  };
};