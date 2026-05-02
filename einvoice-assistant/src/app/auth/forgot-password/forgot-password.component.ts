import { Component, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ReactiveFormsModule, FormBuilder, Validators } from '@angular/forms';
import { Router, RouterModule } from '@angular/router';
import { AuthService } from '../../core/services/auth.service';

@Component({
    selector: 'app-forgot-password',
    standalone: true,
    imports: [CommonModule, ReactiveFormsModule, RouterModule],
    templateUrl: './forgot-password.component.html',
    styleUrls: ['./forgot-password.component.css'],
})
export class ForgotPasswordComponent {
    loading = signal(false);
    error = signal('');

    form: any;

    constructor(
    private fb: FormBuilder,
    private auth: AuthService,
    private router: Router,
    ) {
        this.form = this.fb.group({
            email: ['', [Validators.required, Validators.email]],
        });
    }

    submit() {
        this.form.markAllAsTouched();
        if (this.form.invalid) 
            return;

        this.loading.set(true);
        this.error.set('');

        const email = this.form.value.email!.toLowerCase().trim();

        this.auth.forgotPassword(email).subscribe({
            next: (res: any) => {
                this.loading.set(false);

                const userId = res.data?.userId;
                if (!userId) {
                    this.error.set('No account found with this email address.');
                    return;
                }

                this.router.navigate(['/verify-email'], {
                    state: { userId: res.data.userId, email, nextStep: 'reset' }
                });
            },
            error: (err: any) => {
                this.loading.set(false);
                this.error.set(err.error?.message || 'Something went wrong. Please try again.');
            }
        });
    }

    isInvalid(name: string) {
        const c = this.form.get(name);
        return c?.invalid && c?.touched;
    }
}