import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { AuthService } from '../services/auth.service';

export const authGuard: CanActivateFn = () => {
    const auth = inject(AuthService);
    const router = inject(Router);

    if (!auth.isLoggedIn()) {
        router.navigate(['/login']);
        return false;
    }

    // User is authenticated but has not completed company setup yet.
    // This happens when: admin registered + verified email but never
    // submitted company details. The login endpoint issues a token
    // regardless, so we must catch it here on every protected route.
    const user = auth.currentUser();
    if (user && !user.company_id) {
        router.navigate(['/register'], { queryParams: { step: 'company' } });
        return false;
    }

    return true;
};