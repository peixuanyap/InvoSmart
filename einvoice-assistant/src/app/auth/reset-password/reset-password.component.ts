import { Component, OnInit, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import {
  ReactiveFormsModule, FormBuilder, Validators,
  AbstractControl, ValidationErrors,
} from '@angular/forms';
import { Router, RouterModule } from '@angular/router';
import { AuthService } from '../../core/services/auth.service';

function passwordStrength(control: AbstractControl): ValidationErrors | null {
    const v = control.value as string;
    if (!v) return null;

    const regex = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[!@#$%^&*()_+\-=\[\]{};':"\\|,.<>\/?]).{8,}$/;

    return regex.test(v) ? null : { weakPassword: true};
}

function passwordMatch(group: AbstractControl): ValidationErrors | null {
    const pw = group.get('password')?.value;
    const cpw = group.get('confirmPassword')?.value;

    return pw && cpw && pw !== cpw ? { mismatch: true} : null;
}

@Component({
    selector: 'app-reset-password',
    standalone: true,
    imports: [CommonModule, ReactiveFormsModule, RouterModule],
    templateUrl: './reset-password.component.html',
    styleUrls: ['./reset-password.component.css'],
})
export class ResetPasswordComponent implements OnInit {
    step = signal<'form' | 'success'>('form');
 
    loading = signal(false);
    error = signal('');
    showPw = signal(false);
    showCpw = signal(false);
    
    email  = '';
    userId: number | null = null;
    confirmedOtp = '';

    form: any;

    constructor(
        private fb: FormBuilder,
        private auth: AuthService,
        private router: Router,
    ) {
        this.form = this.fb.group({
            newPassword:     ['', [Validators.required, passwordStrength]],
            confirmPassword: ['', Validators.required],
        }, { validators: passwordMatch });

        const nav   = this.router.getCurrentNavigation();
        const state = nav?.extras?.state as any;
        if (state) {
            this.email = state.email || '';
            this.userId = state.userId || null;
            this.confirmedOtp = state.confirmedOtp || '';
        }
    }

    ngOnInit() {
        if (!this.email || !this.confirmedOtp) {
            this.router.navigate(['/forgot-password']);
        }
    }

    submit() {
        this.form.markAllAsTouched();
        if (this.form.invalid) 
            return;
    
        this.loading.set(true);
        this.error.set('');
    
        this.auth.resetPassword({
            email: this.email,
            otp: this.confirmedOtp,
            newPassword: this.form.value.newPassword!,
            confirmNewPassword:this.form.value.confirmPassword!,
        }).subscribe({
            next: () => {
                this.loading.set(false);
                this.step.set('success');
            },
            error: (err: any) => {
                this.loading.set(false);
                this.error.set(err.error?.message || 'Failed to reset password. Please try again.');
            }
        });
    }

    goToLogin() { 
        this.router.navigate(['/login']); 
    }

    get pwVal() { return this.form.get('newPassword')?.value || ''; }
    get pwHasUpper() { return /[A-Z]/.test(this.pwVal); }
    get pwHasLower() { return /[a-z]/.test(this.pwVal); }
    get pwHasNumber() { return /\d/.test(this.pwVal); }
    get pwHasSpecial() { return /[!@#$%^&*()\-_=+]/.test(this.pwVal); }
    get pwLongEnough() { return this.pwVal.length >= 8; }
    
    f(n: string) { 
        return this.form.get(n); 
    }
}