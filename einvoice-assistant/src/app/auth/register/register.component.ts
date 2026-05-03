import { Component, OnInit, signal } from "@angular/core";
import { CommonModule } from "@angular/common";
import { ReactiveFormsModule, FormBuilder, Validators, AbstractControl, ValidationErrors, FormGroup } from "@angular/forms";
import { Router, RouterModule } from '@angular/router'
import { AuthService } from '../../core/services/auth.service';
import { PermissionsService } from '../../core/services/permissions.service';
import { PLATFORM_ID, Inject } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';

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
    selector: 'app-register',
    standalone: true,
    imports: [CommonModule, ReactiveFormsModule, RouterModule],
    templateUrl: './register.component.html',
    styleUrls: ['./register.component.css']
})
export class RegisterComponent implements OnInit {
    currentStep = 1;
    loading = signal(false);
    error = signal('');
    showPw = signal(false);
    showCpw = signal(false);

    private userId: number | null = null;
    private userEmail = '';

    adminForm: any;
    companyForm: any;

    private isBrowser = false;

    registrationTypes = [
        { value: 'BRN', label: 'Business Registration Number (BRN)' },
        { value: 'NRIC', label: 'NRIC (Individual / Sole Proprietor)' },
        { value: 'PASSPORT', label: 'Passport Number' },
        { value: 'ARMY', label: 'Army / Police Number' },
    ];

    constructor(
        private fb: FormBuilder,
        private auth: AuthService,
        private perms:  PermissionsService,
        private router: Router,
        @Inject(PLATFORM_ID) platformId: object
    ) {
        this.isBrowser = isPlatformBrowser(platformId);

        this.adminForm = this.fb.group({
            name: ['', [Validators.required, Validators.minLength(3), Validators.maxLength(30)]],
            email: ['', [Validators.required, Validators.email]],
            password: ['', [Validators.required, passwordStrength]],
            confirmPassword: ['', Validators.required],
        }, { validators: passwordMatch });

        this.companyForm = this.fb.group({
            companyName: ['', [Validators.required, Validators.minLength(2)]],
            tin: ['', Validators.required],
            reg_type: ['', Validators.required],
            reg_no: ['', Validators.required],
            phone: ['', [ Validators.required, Validators.pattern(/^\+?[0-9\s\-]{8,15}$/)]],
            email: ['', [ Validators.required, Validators.email]],
            add_line1: ['', Validators.required],
            add_line2: [''],
            add_line3: [''],
            city: ['', Validators.required],
            state: ['', Validators.required],
            postcode: ['', [Validators.required, Validators.pattern(/^\d{5}$/)]],
            country: [''],
        });
    }

    ngOnInit() {
        if (!this.isBrowser) return;

        const userId = sessionStorage.getItem('pendingCompanyUserId');

        if (userId) {
            this.userId = Number(userId);
            this.currentStep = 2;
        }
    }

    adminFormSubmit() {
        this.adminForm.markAllAsTouched();
        if (this.adminForm.invalid) return;

        this.loading.set(true);
        this.error.set('');

        const { name, email, password, confirmPassword } = this.adminForm.value;
        this.auth.createAdminAccount({ 
            name: name!, 
            email: email!, 
            password: password!,
            confirmPassword: confirmPassword!,
            role: "super_admin",
        }).subscribe({
            next: (res) => {
                this.loading.set(false);
                this.userId = res.data.userId;
                this.userEmail = res.data.email;

                if (typeof window !== 'undefined') {
                    sessionStorage.setItem('pendingCompanyUserId', String(res.data.userId));
                    sessionStorage.setItem('pendingCompanyEmail', res.data.email);
                }

                this.router.navigate(['/verify-email'], {
                    state: { userId: res.data.userId, email: res.data.email, nextStep: 'company'}
                });
            },
            error: (err) => {
                this.loading.set(false);
                this.error.set(err.error?.message || 'Registration failed')
            }
        });
    }

    companyFormSubmit() {
        this.companyForm.markAllAsTouched();
        if (this.companyForm.invalid || !this.userId) return;

        this.loading.set(true);
        this.error.set('');

        const v = this.companyForm.value;

        this.auth.createCompanyAccount({
            userId: this.userId,
            companyName: v.companyName,
            tin: v.tin,
            reg_type: v.reg_type,
            reg_no: v.reg_no,
            phone: v.phone ?? '',
            email: v.email ?? '',
            add_line1: v.add_line1,
            add_line2: v.add_line2 ?? '',
            add_line3: v.add_line3 ?? '',
            city: v.city,
            state: v.state,
            postcode: v.postcode,
            country: v.country,
        }).subscribe({
            next: (res) => {
                this.loading.set(false);
                const role = res.data?.user?.role ?? 'super_admin';
                this.perms.loadFromRole(role);

                if (this.isBrowser) {
                    sessionStorage.removeItem('pendingCompanyUserId');
                    sessionStorage.removeItem('pendingCompanyEmail');
                }

                this.router.navigate(['/dashboard']);
            },
            error: (err) => {
                this.loading.set(false);
                this.error.set(err.error?.message || 'Company setup failed')
            }
        });
    }

    skip() {
        this.perms.loadFromRole('super_admin');
        this.router.navigate(['/dashboard']);
    }

    f1(n: string) { return this.adminForm.get(n); }
    f2(n: string) { return this.companyForm.get(n); }
    inv1(n: string) { const c = this.f1(n); return c?.invalid && c?.touched; }
    inv2(n: string) { const c = this.f2(n); return c?.invalid && c?.touched; }
    
    // Password strength hints
    get pwValue() { return this.f1('password')?.value || ''; }
    get pwHasUpper() { return /[A-Z]/.test(this.pwValue); }
    get pwHasLower() { return /[a-z]/.test(this.pwValue); }
    get pwHasNumber() { return /\d/.test(this.pwValue); }
    get pwHasSpecial() { return /[!@#$%^&*()_+\-=\[\]{};':"\\|,.<>\/?]/.test(this.pwValue); }
    get pwLongEnough() { return this.pwValue.length >= 8; }
}
