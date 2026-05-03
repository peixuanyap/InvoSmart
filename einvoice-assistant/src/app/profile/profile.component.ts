// frontend/src/app/profile/profile.component.ts
import { Component, OnInit, signal, computed, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ReactiveFormsModule, FormBuilder, Validators } from '@angular/forms';
import { RouterModule } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { AuthService } from '../core/services/auth.service';
import { PermissionsService } from '../core/services/permissions.service';

@Component({
    selector: 'app-profile',
    standalone: true,
    imports: [CommonModule, ReactiveFormsModule, RouterModule],
    templateUrl: './profile.component.html',
    styleUrls: ['./profile.component.css'],
})
export class ProfileComponent implements OnInit {
    activeSection = signal<'profile' | 'company' | 'invoice'>('profile');
    savingProfile = signal(false);
    savingCompany = signal(false);
    savingInvoice = signal(false);
    successMsg = signal('');
    errorMsg = signal('');

    private readonly auth = inject(AuthService);
    private readonly perms = inject(PermissionsService);
    private readonly http = inject(HttpClient);
    private readonly fb = inject(FormBuilder);
    private readonly api = 'http://localhost:5001/api';

    currentUser = computed(() => this.auth.currentUser());
    isAdmin = computed(() => ['admin','super_admin'].includes(this.currentUser()?.role ?? ''));
    canEditCompany = computed(() => this.isAdmin() || this.perms.canManageCompanies());

    initials = computed(() => {
    const name = this.currentUser()?.name ?? '';
    return name.split(' ').map(n => n[0]).slice(0, 2).join('').toUpperCase() || '?';
    });

    // ── User profile form (name + phone only — email is read-only) ──
    profileForm = this.fb.group({
    firstName: ['', [Validators.required, Validators.minLength(2)]],
    lastName: [''],
    phone: ['', [Validators.pattern(/^\+?[0-9\s\-]{8,20}$/)]],
    });

    // ── Company form — all LHDN fields ────────────────────────────
    companyForm = this.fb.group({
        name: ['', Validators.required],
        tin: ['', Validators.required],
        registrationType: ['BRN', Validators.required],
        registrationNo: ['', Validators.required],
        sst: [''],
        tourismTaxRegNo: [''],
        msicCode: [''],
        businessDescription: [''],
        phone: [''],
        email: ['', [Validators.email]],
        addLine1: [''],
        addLine2: [''],
        addLine3: [''],
        city: [''],
        state: [''],
        postcode: [''],
        country: ['Malaysia'],
    });

    // ── Invoice settings ──────────────────────────────────────────
    invoiceForm = this.fb.group({
        defaultCurrency: ['MYR'],
        invoicePrefix: ['INV'],
        invoiceNumberFormat: ['PREFIX-YYYY-NNNN'],
        defaultTaxType: ['01'],
        defaultTaxRate: ['6'],
        defaultPaymentTerms: ['30'],
        defaultPaymentMode: ['03'],
        digitalSignature: [false],
        autoValidateLhdn: [true],
        consolidatedInvoice: [false],
    });

    readonly registrationTypes = [
    { value: 'BRN', label: 'Business Registration Number (BRN)' },
    { value: 'NRIC', label: 'NRIC (Individual)' },
    { value: 'PASSPORT', label: 'Passport Number' },
    { value: 'ARMY', label: 'Army / Police Number' },
    ];

    readonly malaysianStates = [
        'Johor','Kedah','Kelantan','Melaka','Negeri Sembilan','Pahang',
        'Perak','Perlis','Pulau Pinang','Sabah','Sarawak','Selangor',
        'Terengganu','W.P. Kuala Lumpur','W.P. Labuan','W.P. Putrajaya',
    ];

    readonly taxTypes = [
        { value: '01', label: '01 — Sales Tax (SST)' },
        { value: '02', label: '02 — Service Tax (SST)' },
        { value: 'E',  label: 'E — Tax Exempt' },
        { value: 'AE', label: 'AE — Zero-rated' },
    ];

    readonly paymentModes = [
        { value: '01', label: '01 — Cash' },
        { value: '02', label: '02 — Cheque' },
        { value: '03', label: '03 — Bank Transfer' },
        { value: '04', label: '04 — Credit Card' },
        { value: '05', label: '05 — Debit Card' },
        { value: '06', label: '06 — e-Wallet / Online' },
        { value: '07', label: '07 — Digital Bank' },
        { value: '08', label: '08 — Others' },
    ];

    readonly numberFormats = [
        { value: 'PREFIX-YYYY-NNNN', label: 'INV-2024-0001' },
        { value: 'PREFIX-YYYYMM-NNNN', label: 'INV-202401-0001' },
        { value: 'PREFIX-NNNN', label: 'INV-0001' },
        { value: 'YYYYMMDD-NNNN', label: '20240115-0001' },
    ];

    ngOnInit() {
        this.loadProfile();
        this.loadCompany();
    }

    // ── Load user profile ─────────────────────────────────────────
    loadProfile() {
        this.http.get<any>(`${this.api}/auth/me`).subscribe({
            next: (user) => {
                const parts = (user.name || '').split(' ');
                this.profileForm.patchValue({
                    firstName: parts[0] || '',
                    lastName:  parts.slice(1).join(' ') || '',
                    phone:     user.phone || '',
                });
            },
            error: () => {}
        });
    }

    // ── Load company ──────────────────────────────────────────────
    loadCompany() {
    this.http.get<any>(`${this.api}/company`).subscribe({
        next: (res) => {
            const c = res.data;
            this.companyForm.patchValue({
                name: c.name, tin: c.tin,
                registrationType: c.registration_type,
                registrationNo:   c.registration_no,
                sst: c.sst || '', tourismTaxRegNo: c.tourism_tax_registration_no || '',
                msicCode: c.msic_code || '', businessDescription: c.business_description || '',
                phone: c.phone || '', email: c.email || '',
                addLine1: c.add_line1 || '', addLine2: c.add_line2 || '',
                addLine3: c.add_line3 || '', city: c.city || '',
                state: c.state || '', postcode: c.postcode || '',
                country: c.country || 'Malaysia',
            });
        },
        error: () => {}
    });
    }

    // ── Save profile ──────────────────────────────────────────────
    saveProfile() {
        this.profileForm.markAllAsTouched();
        if (this.profileForm.invalid) 
            return;

        this.savingProfile.set(true); 
        this.clearMessages();

        const { firstName, lastName, phone } = this.profileForm.value;
        const name = `${firstName} ${lastName}`.trim();

        this.http.patch<any>(`${this.api}/user/profile`, { name, phone }).subscribe({
            next: () => { 
                this.savingProfile.set(false); 
                this.showSuccess('Profile updated successfully.'); },
            error: (err) => { 
                this.savingProfile.set(false); 
                this.errorMsg.set(err.error?.message || 'Failed to save.'); }
        });
    }

    // ── Save company ──────────────────────────────────────────────
    saveCompany() {
        this.companyForm.markAllAsTouched();
        if (this.companyForm.invalid) 
            return;

        this.savingCompany.set(true); this.clearMessages();

        this.http.patch<any>(`${this.api}/company`, this.companyForm.value).subscribe({
            next: () => { 
                this.savingCompany.set(false); 
                this.showSuccess('Company details updated.'); },
            error: (err) => { 
                this.savingCompany.set(false); 
                this.errorMsg.set(err.error?.message || 'Failed to save.'); }
        });
    }

    // ── Save invoice settings ─────────────────────────────────────
    saveInvoice() {
        this.savingInvoice.set(true); 
        this.clearMessages();

        this.http.patch<any>(`${this.api}/company/invoice-settings`, this.invoiceForm.value).subscribe({
            next: () => { 
                this.savingInvoice.set(false); 
                this.showSuccess('Invoice settings saved.'); },
            error: (err) => { 
                this.savingInvoice.set(false); 
                this.errorMsg.set(err.error?.message || 'Failed to save.'); }
        });
    }

    scrollTo(section: 'profile' | 'company' | 'invoice') {
        this.activeSection.set(section);
        const el = document.getElementById(`section-${section}`);
        el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    private showSuccess(msg: string) {
        this.successMsg.set(msg);
        setTimeout(() => this.successMsg.set(''), 4000);
    }
    
    private clearMessages() { 
        this.successMsg.set(''); 
        this.errorMsg.set(''); 
    }

    f1(n: string) { return this.profileForm.get(n); }
    f2(n: string) { return this.companyForm.get(n); }
    f3(n: string) { return this.invoiceForm.get(n); }
    inv1(n: string) { const c = this.f1(n); return c?.invalid && c?.touched; }
    inv2(n: string) { const c = this.f2(n); return c?.invalid && c?.touched; }
}