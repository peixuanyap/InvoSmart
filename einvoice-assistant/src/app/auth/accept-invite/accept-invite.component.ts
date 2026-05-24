import { Component, inject, OnInit, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ReactiveFormsModule, FormBuilder, Validators, AbstractControl, ValidationErrors } from '@angular/forms';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { AuthService } from '../../core/services/auth.service';
import { PermissionsService } from '../../core/services/permissions.service';
 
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
    selector: 'app-accept-invite',
    standalone: true,
    imports: [CommonModule, ReactiveFormsModule, RouterModule],
    templateUrl: './accept-invite.component.html',
    styleUrls: ['./accept-invite.component.css'],
})
export class AcceptInviteComponent implements OnInit {
    step      = signal<'validating' | 'form' | 'success' | 'invalid'>('validating');
    inviteInfo = signal<any>(null);
    loading   = signal(false);
    error     = signal('');
    showPw    = signal(false);
    showCpw   = signal(false);
    
    private token = '';
    private perms = inject(PermissionsService);

    form: any;

    constructor (
        private fb: FormBuilder,
        private route: ActivatedRoute,
        private auth: AuthService,
        private router: Router
    ) {
        this.form = this.fb.group({
            password: ['', [Validators.required, passwordStrength]],
            confirmPassword: ['', Validators.required],
            agreeTerms: [false, Validators.requiredTrue],
        }, { validators: passwordMatch });
    }

    ngOnInit() {
        if (this.auth.isLoggedIn()) {
            localStorage.removeItem('token');
            localStorage.removeItem('user');
            this.auth.currentUser.set(null);  // reset signal, no navigation
        }

        this.token = this.route.snapshot.queryParamMap.get('token') ?? '';
    
        if (!this.token) { 
            this.step.set('invalid'); 
            return; 
        }
    
        // Validate token before showing the form
        this.auth.validateInviteToken(this.token).subscribe({
            next: (res: any) => {
                this.inviteInfo.set(res.data);
                this.step.set('form');
            },
            error: (err: any) => {
                this.error.set(err.error?.message || 'This invitation link is invalid or has expired.');
                this.step.set('invalid');
            }
        });
    }

    submit() {
        this.form.markAllAsTouched();
        if (this.form.invalid) 
            return;

        this.loading.set(true);
        this.error.set('');

        this.auth.acceptInvite({
            token: this.token,
            password: this.form.value.password!,
            confirmPassword: this.form.value.confirmPassword!,
        }).subscribe({
            next: (res: any) => { 
                this.loading.set(false); 

                const user = res?.data?.user;
                if (user?.role) {
                    this.perms.loadFromRole(user.role);
                }

                this.step.set('success'); 
                setTimeout(() => this.router.navigate(['/dashboard']), 1800);
            },
            error: (err: any) => { 
                this.loading.set(false); 
                this.error.set(err.error?.message || 'Failed to activate account.'); 
            }
        });
    }
 
    goToLogin() { 
        this.router.navigate(['/login']); 
    }
 
    initials(name?: string) {
        return (name || '?').split(' ').map(n => n[0]).slice(0, 2).join('').toUpperCase();
    }
    
    formatExpiry(d?: string) {
        if (!d) return '';
        return new Date(d).toLocaleDateString('en-MY', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    }
    
    get pwValue() { return this.form.get('password')?.value || ''; }
    get pwHasUpper() { return /[A-Z]/.test(this.pwValue); }
    get pwHasLower() { return /[a-z]/.test(this.pwValue); }
    get pwHasNumber() { return /\d/.test(this.pwValue); }
    get pwHasSpecial() { return /[!@#$%^&*()\-_=+]/.test(this.pwValue); }
    get pwLongEnough() { return this.pwValue.length >= 8; }
    
    f(n: string) { 
        return this.form.get(n); 
    }

    inv(n: string) { 
        const c = this.f(n); 
        return c?.invalid && c?.touched; 
    }
}