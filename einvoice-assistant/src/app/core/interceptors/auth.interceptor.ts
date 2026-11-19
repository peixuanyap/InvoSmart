import { Injectable } from '@angular/core'
import { HttpErrorResponse, HttpEvent, HttpHandler, HttpInterceptor, HttpRequest } from '@angular/common/http'
import { Observable, throwError } from 'rxjs'
import { AuthService } from '../services/auth.service'
import { catchError } from 'rxjs/operators';
import { PermissionsService } from '../services/permissions.service';
import { Router } from '@angular/router';

@Injectable()
export class AuthInterceptor implements HttpInterceptor {
    constructor ( 
        private auth: AuthService,
        private permissions: PermissionsService,
        private router: Router 
    ) {}

    intercept(req: HttpRequest<any>, next: HttpHandler): Observable<HttpEvent<any>> {
        const publicRoutes = [
            '/auth/login',
            '/auth/register/admin',
            '/auth/register/company',
            '/auth/verify-email',
            '/auth/verify-reset-otp',
            '/auth/resend-otp',
            '/auth/forgot-password',
            '/auth/reset-password',
            '/admin/invite/validate',
            '/admin/invite/accept',
        ];

        if (publicRoutes.some(url => req.url.includes(url))) {
            return next.handle(req);
        }

        const token = this.auth.getToken();

        if (!token) {
            return next.handle(req);
        }

        const authReq = token
            ? req.clone({ setHeaders: { Authorization: `Bearer ${token}` } })
            : req;
        
        return next.handle(authReq).pipe(
            catchError((err: HttpErrorResponse) => {
                // ── 401 Unauthorized — token expired or invalid ───────────
                // Force logout so the user is sent to login and must
                // re-authenticate. This also covers the case where the
                // JWT secret changes on the server.
                if (err.status === 401) {
                    this.forceLogout();
                }
                if (err.status === 403 && err.error?.code === 'ACCOUNT_DEACTIVATED') {
                    this.forceLogout('Your account has been deactivated. Please contact your administrator.');
                }
                // The company has no active owner: nobody in it may continue.
                if (err.status === 403 && err.error?.code === 'COMPANY_INACTIVE') {
                    this.forceLogout(err.error?.message || "This company's account is inactive because it has no active owner.");
                }
                
                return throwError(() => err);
            })
        );
    }

    private forceLogout(message?: string) {
        // Clear storage and signals without calling auth.logout()
        // (which would trigger another navigation and potentially loop)
        localStorage.removeItem('token');
        localStorage.removeItem('user');
        this.auth.currentUser.set(null);
        this.permissions.clear();
 
        // Navigate to login, optionally carrying an error message
        // that the login component can display
        this.router.navigate(['/login'], {
            state: { sessionError: message || 'Your session has expired. Please sign in again.' }
        });
    }
}