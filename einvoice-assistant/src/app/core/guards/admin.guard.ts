import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { AuthService } from '../services/auth.service';

export const adminGuard: CanActivateFn = () => {
    const auth = inject(AuthService);
    const router = inject(Router);
    
    if (!auth.isLoggedIn()) { 
        router.navigate(['/login']); 
        return false; 
    }

    const role = auth.currentUser()?.role;
    if (role === 'admin' || role === 'super_admin') {
        return true;
    }
    
    router.navigate(['/dashboard']);
    return false;
};