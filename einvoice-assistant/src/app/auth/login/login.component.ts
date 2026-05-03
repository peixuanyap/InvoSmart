import { Component, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ReactiveFormsModule, FormBuilder, Validators } from '@angular/forms';
import { AuthService } from '../../core/services/auth.service';
import { Router, RouterModule } from '@angular/router';
import { PermissionsService } from '../../core/services/permissions.service';

@Component({
    selector: 'app-login',
    standalone: true,
    imports: [CommonModule, ReactiveFormsModule, RouterModule],
    templateUrl: './login.component.html',
    styleUrls: ['./login.component.css']
})
export class LoginComponent {
    loading = signal(false);
    error = signal<string | null>(null);
    showPw = signal(false);

    loginForm: any;
    
    constructor(
        private fb: FormBuilder, 
        private authService: AuthService,
        private perms: PermissionsService,
        private router: Router
    ) {
        this.loginForm = this.fb.group({
            email: ['', [Validators.required, Validators.email]],
            password: ['', [Validators.required, Validators.minLength(6)]]
        });

        // Already logged in, redirect to dashboard
        if (this.authService.isLoggedIn()) {
            this.router.navigate(['/dashboard']);
        }
    }

    submit() {
        this.loginForm.markAllAsTouched();
        if (this.loginForm.invalid) {
            return;
        }

        this.loading.set(true);
        this.error.set(null);

        const { email, password } = this.loginForm.value;

        this.authService.login(email!, password!).subscribe({
            next: (res: any) => {
                this.loading.set(false);

                const role = res.data?.role ?? this.authService.currentUser()?.role;
                if (role) {
                    this.perms.loadFromRole(role);
                }

                this.router.navigate(['/dashboard']);
            },
            error: (err: any) => {
                this.loading.set(false);
                const body = err.error;

                if (body?.data?.requireVerify) {
                    this.router.navigate(['/verify-email'], {
                        state: { userId: body.data.userId, email: body.data.email, nextStep: '' } 
                    });
                    return;
                }

                this.error.set(body?.message || 'Invalid email or password');
            }
        });
    }

    f(name: string) {
        return this.loginForm.get(name);
    }

    isInvalid(name: string) {
        const control = this.f(name);
        return control?.invalid && (control.dirty || control.touched);
    }
}
