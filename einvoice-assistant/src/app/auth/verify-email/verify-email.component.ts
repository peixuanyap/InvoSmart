import { Component, OnInit, OnDestroy, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ReactiveFormsModule, FormBuilder, Validators } from '@angular/forms';
import { AuthService } from '../../core/services/auth.service';
import { Router, RouterModule } from '@angular/router';

@Component({
    selector: 'app-verify-email',
    standalone: true,
    imports: [CommonModule, ReactiveFormsModule, RouterModule],
    templateUrl: './verify-email.component.html',
    styleUrls: ['./verify-email.component.css']
})
export class VerifyEmailComponent implements OnInit, OnDestroy {
    loading = signal(false);
    resending = signal(false);
    error = signal('');
    success = signal('');
    countdown = signal(60);
    nextStep = '';

    userId!: number;
    email = '';

    private timer: any;

    form: any;

    constructor(
        private fb: FormBuilder, 
        private authService: AuthService, 
        private router: Router
    ){
        this.form = this.fb.group({
            code: ['', [Validators.required, Validators.minLength(6), Validators.maxLength(6), Validators.pattern(/^\d{6}$/)]]
        });

        const nav = this.router.getCurrentNavigation();
        const state = nav?.extras?.state as any;
        if (state) {
            this.userId   = state.userId;
            this.email    = state.email;
            this.nextStep = state.nextStep || '';
        }
    }

    ngOnInit() {
        if (!this.userId) {
            this.router.navigate(['/login']);
            return;
        }
        this.startCountdown();
    }

    ngOnDestroy() {
        clearInterval(this.timer);
    }

    startCountdown() {
        this.countdown.set(60);
        this.timer = setInterval(() => {
            this.countdown.update(c => {
                if (c <= 1) { clearInterval(this.timer); return 0; }
                return c - 1;
            });
        }, 1000);
    }

    submit() {
        this.form.markAllAsTouched();
        if (this.form.invalid) return;
    
        this.loading.set(true);
        this.error.set('');
    
        const code = this.form.value.code!;
    
        this.authService.verifyEmail(this.userId, code).subscribe({
            next: () => {
                this.loading.set(false);
                if (this.nextStep === 'company') {
                    this.router.navigate(['/register/company'], {
                        state: { userId: this.userId }
                    });
                } else {
                    // Verified from login flow — go to login
                    this.success.set('Email verified! You can now log in.');
                    setTimeout(() => this.router.navigate(['/login']), 1500);
                }
            },
            error: (err) => {
                this.loading.set(false);
                this.error.set(err.error?.message || 'Invalid code. Please try again.');
            }
        });
    }

    resend() {
        if (this.countdown() > 0) return;
        this.resending.set(true);
        this.error.set('');

        this.authService.resendOTP(this.email, "email_verification").subscribe({
            next: () => {
                this.resending.set(false);
                this.success.set('New OTP sent to your email')
                this.startCountdown();
                setTimeout(() => this.success.set(''), 3000);
            },
            error: (err) => {
                this.resending.set(false);
                this.error.set(err.error?.message || 'Failed to resend')
            }
        });
    }

    // Auto-format: only allow digits
    onCodeInput(event: Event) {
        const input = event.target as HTMLInputElement;
        input.value = input.value.replace(/\D/g, '').slice(0, 6);
        this.form.get('code')?.setValue(input.value);
    }
}