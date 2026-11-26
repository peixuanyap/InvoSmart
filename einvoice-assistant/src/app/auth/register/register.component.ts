import { Component, OnInit, signal, Inject, ViewChild, ElementRef } from "@angular/core";
import { CommonModule } from "@angular/common";
import { ReactiveFormsModule, FormBuilder, Validators, AbstractControl, ValidationErrors } from "@angular/forms";
import { Router, RouterModule } from '@angular/router'
import { AuthService } from '../../core/services/auth.service';
import { PermissionsService } from '../../core/services/permissions.service';
import { PLATFORM_ID } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { LhdnLookupService } from '../../core/services/lhdn-lookup.service';
import {
    notBlank, tinValidator, registrationValidator, sstValidator, phoneValidator,
    emailValidator, msicValidator, postcodeValidator, errorMessageOf,
} from '../../core/validators/lhdn.validators';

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
    needsVerification = signal(false);
    resendingOtp = signal(false);

    checking = signal(false);   // true while the status API call is in flight

    private userId: number | null = null;
    private userEmail = '';

    adminForm: any;
    companyForm: any;

    private isBrowser = false;

    constructor(
        private fb: FormBuilder,
        private auth: AuthService,
        private perms:  PermissionsService,
        readonly lhdn: LhdnLookupService,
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

        // The same LHDN format rules as the Profile page and the backend
        // (lhdn.validators.ts). notBlank: a field of only spaces is empty.
        this.companyForm = this.fb.group({
            companyName: ['', [notBlank, Validators.minLength(2), Validators.maxLength(300)]],
            tin: ['', [notBlank, tinValidator]],
            reg_type: ['', Validators.required],
            // The number's format depends on the ID type chosen above.
            reg_no: ['', [notBlank, registrationValidator(() => this.regType)]],
            phone: ['', [notBlank, phoneValidator]],
            email: ['', [notBlank, emailValidator]],
            add_line1: ['', notBlank],
            add_line2: [''],
            add_line3: [''],
            city: ['', notBlank],
            state: ['', Validators.required],
            postcode: ['', [notBlank, postcodeValidator]],
            country: ['MYS'],
            // Every e-Invoice carries the supplier's MSIC code, business
            // activity and SST number (or NA), so the profile needs all three.
            msic_code: ['', [Validators.required, msicValidator]],
            business_description: ['', notBlank],
            sst: [''],
            sst_registered: [true],
        });
        this.companyForm.get('sst_registered').valueChanges.subscribe((on: boolean) => this.applySstRule(on));
        this.applySstRule(true);
        // Re-check the number when the ID type changes (a BRN and an NRIC differ).
        this.companyForm.get('reg_type').valueChanges.subscribe((t: string) => {
            this.regType = t || '';
            this.companyForm.get('reg_no').updateValueAndValidity();
        });
    }

    /** Mirrors reg_type for the registration-number validator. */
    private regType = '';

    /** SST number is required (and must be well-formed) unless not SST-registered. */
    private applySstRule(registered: boolean) {
        const sst = this.companyForm.get('sst');
        sst.setValidators(registered ? [notBlank, sstValidator] : null);
        if (!registered) sst.setValue('', { emitEvent: false });
        sst.updateValueAndValidity({ emitEvent: false });
    }

    // ── MSIC dropdown (searchable; works on phones, unlike <datalist>) ──
    msicOpen = false;
    msicSearch = '';
    @ViewChild('msicSearchBox') private msicSearchBox?: ElementRef<HTMLInputElement>;

    /** Up to 50 matches by code or activity; the first 50 when nothing is typed. */
    filteredMsic() {
        const q = this.msicSearch.trim().toLowerCase();
        const list = q
            ? this.lhdn.msicCodes.filter(m => m.Code.includes(q) || m.Description.toLowerCase().includes(q))
            : this.lhdn.msicCodes;
        return list.slice(0, 50);
    }

    toggleMsic() {
        if (this.msicOpen) { this.closeMsic(); return; }
        this.msicOpen = true;
        this.msicSearch = '';
        setTimeout(() => this.msicSearchBox?.nativeElement.focus());
    }

    closeMsic() {
        this.msicOpen = false;
        this.companyForm.get('msic_code').markAsTouched();
    }

    /** Picks the code and, if the activity is still empty, fills it in. */
    selectMsic(code: string) {
        this.companyForm.patchValue({ msic_code: code });
        const desc = this.lhdn.getMsic(code);
        if (desc !== code && !this.companyForm.get('business_description').value) {
            this.companyForm.patchValue({ business_description: desc });
        }
        this.closeMsic();
    }

    msicLabel(): string {
        const code = this.companyForm.get('msic_code').value;
        return code ? `${code} — ${this.lhdn.getMsic(code)}` : '';
    }

    ngOnInit() {
        if (!this.isBrowser) return;

        // ── Resolve userId from storage ────────────────────────────────────
        const sessionUserId = sessionStorage.getItem('pendingCompanyUserId');
        if (sessionUserId) {
            this.userId    = Number(sessionUserId);
            this.userEmail = sessionStorage.getItem('pendingCompanyEmail') || '';
        } else {
            // Fallback: logged-in user with null company_id (e.g. came via login flow)
            const storedUser = localStorage.getItem('user');
            if (storedUser) {
                try {
                    const parsed = JSON.parse(storedUser);
                    if (parsed?.id && !parsed?.company_id) {
                        this.userId    = parsed.id;
                        this.userEmail = parsed.email || '';
                        sessionStorage.setItem('pendingCompanyUserId', String(parsed.id));
                        sessionStorage.setItem('pendingCompanyEmail',  parsed.email || '');
                    }
                } catch { /* ignore */ }
            }
        }

        if (!this.userId) {
            // No userId found at all — show step 1 (start fresh)
            this.currentStep = 1;
            return;
        }

        // ── Gate: verify email status in DB before showing the company form ─
        // This catches the case where the user navigated here without verifying,
        // or returned after verifying in another tab.
        this.checking.set(true);
        this.auth.checkUserStatus(this.userId).subscribe({
            next: (res) => {
                this.checking.set(false);
                const { is_verified, has_company } = res.data;

                if (has_company) {
                    // Already registered (e.g. finished on another device): clear
                    // the pending keys AND this device's saved login, whose copy of
                    // the user still has no company. Otherwise the page guard sends
                    // it back here, this page sends it to login, login (seeing a
                    // token) to the dashboard, and round again. logout() clears
                    // the saved login and opens the sign-in page.
                    sessionStorage.removeItem('pendingCompanyUserId');
                    sessionStorage.removeItem('pendingCompanyEmail');
                    this.auth.logout();
                    return;
                }

                if (!is_verified) {
                    // Email not verified — redirect to verify-email immediately
                    // and resend the OTP so they get a fresh code
                    this.auth.resendOTP(this.userEmail, 'email_verification').subscribe();
                    this.router.navigate(['/verify-email'], {
                        state: {
                            userId:   this.userId,
                            email:    this.userEmail,
                            nextStep: 'company',
                        }
                    });
                    return;
                }

                // Email is verified + no company → show the form
                this.currentStep = 2;
            },
            error: () => {
                // If the status check fails (network error etc.), still show the
                // form — the backend will enforce verification on submit anyway.
                this.checking.set(false);
                this.currentStep = 2;
            }
        });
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
        this.needsVerification.set(false);

        // Trim what people type; a stray space must not reach LHDN.
        const v: any = Object.fromEntries(Object.entries(this.companyForm.value)
            .map(([k, val]) => [k, typeof val === 'string' ? val.trim() : val]));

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
            msic_code: v.msic_code,
            business_description: v.business_description,
            sst: v.sst_registered ? v.sst : 'NA',
            sst_registered: !!v.sst_registered,
        }).subscribe({
            next: (res) => {
                this.loading.set(false);
                const role = res.data?.user?.role ?? 'super_admin';
                this.perms.loadFromRole(role);

                if (this.isBrowser) {
                    sessionStorage.removeItem('pendingCompanyUserId');
                    sessionStorage.removeItem('pendingCompanyEmail');
                }

                this.router.navigate(['/login']);
            },
            error: (err) => {
                this.loading.set(false);
                const status  = err.status;
                const message = err.error?.message || '';

                // Backend returns 403 when the email hasn't been verified yet.
                // Show a special banner with a link instead of a generic error.
                if (status === 403 && message.toLowerCase().includes('not verified')) {
                    this.needsVerification.set(true);
                    this.error.set('');
                } else {
                    this.needsVerification.set(false);
                    this.error.set(message || 'Company setup failed');
                }

                // Scroll to top so the banner is visible —
                // the form is long and the user has likely scrolled down
                if (this.isBrowser) {
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                }
            }
        });
    }

    f1(n: string) { return this.adminForm.get(n); }
    f2(n: string) { return this.companyForm.get(n); }
    inv1(n: string) { const c = this.f1(n); return c?.invalid && c?.touched; }
    inv2(n: string) { const c = this.f2(n); return c?.invalid && c?.touched; }
    /** The message under a company field: what is missing, or what is wrong with the format. */
    err2(n: string): string {
        const c = this.f2(n);
        if (!c?.invalid || !c.touched) return '';
        return c.errors?.['required'] ? (RegisterComponent.REQUIRED[n] ?? 'This field is required') : errorMessageOf(c);
    }
    private static readonly REQUIRED: Record<string, string> = {
        companyName: 'Company name is required',
        tin: 'TIN is required',
        reg_type: 'Choose the ID type',
        reg_no: 'Registration number is required',
        msic_code: 'Choose your 5-digit MSIC code',
        business_description: 'Describe your business activity',
        sst: 'Enter your SST number, or tick "Not SST-registered"',
        phone: 'Company phone is required',
        email: 'Company email is required',
        add_line1: 'Street address is required',
        city: 'City is required',
        postcode: 'Postcode is required',
        state: 'Choose the state',
    };
    
    // Password strength hints
    get pwValue() { return this.f1('password')?.value || ''; }
    get pwHasUpper() { return /[A-Z]/.test(this.pwValue); }
    get pwHasLower() { return /[a-z]/.test(this.pwValue); }
    get pwHasNumber() { return /\d/.test(this.pwValue); }
    get pwHasSpecial() { return /[!@#$%^&*()_+\-=\[\]{};':"\\|,.<>\/?]/.test(this.pwValue); }
    get pwLongEnough() { return this.pwValue.length >= 8; }

    // Called when user clicks "Verify email" link from the not-verified banner.
    // Resends the OTP automatically so the user lands on a fresh OTP page.
    goVerifyEmail() {
        this.resendingOtp.set(true);

        const doNavigate = () => {
            this.resendingOtp.set(false);
            this.needsVerification.set(false);
            this.router.navigate(['/verify-email'], {
                state: { userId: this.userId, email: this.userEmail, nextStep: 'company' }
            });
        };

        if (!this.userEmail) { doNavigate(); return; }

        // Resend OTP first — navigate regardless of success or failure
        this.auth.resendOTP(this.userEmail, 'email_verification').subscribe({
            next:  () => doNavigate(),
            error: () => doNavigate(),
        });
    }
}