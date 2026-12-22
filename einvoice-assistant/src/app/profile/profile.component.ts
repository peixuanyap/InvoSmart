// frontend/src/app/profile/profile.component.ts
import { Component, OnInit, signal, computed, inject, ElementRef, DestroyRef, afterNextRender, effect, untracked } from '@angular/core';
import { DigitsOnlyDirective } from '../core/validators/digits-only.directive';
import { CommonModule } from '@angular/common';
import { ReactiveFormsModule, FormsModule, FormBuilder, Validators } from '@angular/forms';
import {
  tinValidator, registrationValidator, sstValidator, tourismTaxValidator,
  phoneValidator, emailValidator, msicValidator, postcodeValidator,
  certexValidator, errorMessageOf,
} from '../core/validators/lhdn.validators';
import { ActivatedRoute, RouterModule } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { debounceTime, distinctUntilChanged, map, startWith } from 'rxjs';
import { HttpClient } from '@angular/common/http';
import { AuthService } from '../core/services/auth.service';
import { PermissionsService } from '../core/services/permissions.service';
import { TourService } from '../core/tour/tour.service';
import { LhdnLookupService } from '../core/services/lhdn-lookup.service';
import { LhdnCodePipe } from '../core/services/lhdn-code.pipe';
import { LhdnConnectionComponent } from './lhdn-connection/lhdn-connection.component';
import { rateForType } from '../core/einvoice/invoice-calc';
import { InvoiceService, LhdnConnection } from '../core/services/invoice.service';

type Section = 'profile' | 'company' | 'invoice' | 'lhdn';

@Component({
    selector: 'app-profile',
    standalone: true,
    imports: [CommonModule, ReactiveFormsModule, RouterModule, FormsModule, LhdnCodePipe, LhdnConnectionComponent, DigitsOnlyDirective],
    templateUrl: './profile.component.html',
    styleUrls: ['./profile.component.css'],
})
export class ProfileComponent implements OnInit {
    activeSection = signal<Section>('profile');
    savingProfile = signal(false);
    savingCompany = signal(false);
    savingInvoice = signal(false);
    successMsg = signal('');
    errorMsg = signal('');

    msicSearch = '';
    msicOpen = false;

    private readonly auth = inject(AuthService);
    private readonly perms = inject(PermissionsService);
    private readonly tour = inject(TourService);   // first-visit tips
    /** True once the company has loaded: the tab's "incomplete" dot waits for it. */
    companyLoaded = signal(false);
    readonly lhdn = inject(LhdnLookupService);

    private readonly http = inject(HttpClient);
    private readonly invoiceSvc = inject(InvoiceService);

    /**
     * Whether the digital signature can be switched on: only with a usable
     * certificate (MyInvois API tab). null while it is being checked.
     */
    readonly signing = signal<{ ready: boolean; reason: string } | null>(null);
    private readonly host = inject(ElementRef<HTMLElement>);
    private readonly destroyRef = inject(DestroyRef);

    /** The page scrolls inside the app shell's <main class="page-content">, not the window. */
    private scroller: HTMLElement | null = null;
    /** True while a click on the nav is scrolling the page: the clicked item stays highlighted. */
    private navScrolling = false;
    private navTimer: ReturnType<typeof setTimeout> | undefined;
    private readonly fb = inject(FormBuilder);
    private readonly route = inject(ActivatedRoute);
    private readonly api = '/api';

    currentUser = computed(() => this.auth.currentUser());
    isAdmin = computed(() => ['admin','super_admin'].includes(this.currentUser()?.role ?? ''));
    canEditCompany = computed(() => this.isAdmin() || this.perms.canManageCompanies());

    roleLabel = computed(() => {
        const r = this.currentUser()?.role;
        return r === 'super_admin' ? 'Owner · Super Admin' : r === 'admin' ? 'Admin' : 'Staff Officer';
    });

    initials = computed(() => {
        const name = this.currentUser()?.name ?? '';
        return name.split(' ').map(n => n[0]).slice(0, 2).join('').toUpperCase() || '?';
    });

    get filteredMsic() {
        if (!this.msicSearch) return this.lhdn.msicCodes.slice(0, 50);
        const q = this.msicSearch.toLowerCase();
        return this.lhdn.msicCodes.filter(m =>
            m.Code.toLowerCase().includes(q) ||
            m.Description.toLowerCase().includes(q)
        ).slice(0, 50);
    }
 
    // Label shown in the MSIC trigger button when a value is selected
    get selectedMsicLabel(): string {
        const code = this.companyForm.get('msicCode')?.value;
        if (!code) return 'Select MSIC code…';
        return `${code} — ${this.lhdn.getMsic(code)}`;
    }

    profileForm = this.fb.group({
        firstName: ['', [Validators.required, Validators.minLength(2)]],
        lastName: [''],
    });

    /**
     * Mirrors companyForm.registrationType. The identity-format validator needs
     * the current scheme, but reading the form from inside its own initializer
     * is circular — so the value is mirrored here and kept in sync below.
     */
    private regType = 'BRN';

    // ── Company form — all LHDN fields ────────────────────────────
    companyForm = this.fb.group({
        name: ['', Validators.required],
        tin: ['', [Validators.required, tinValidator]],
        registrationType: ['BRN', Validators.required],
        // Format depends on the scheme selected above.
        registrationNo: ['', [
            Validators.required,
            registrationValidator(() => this.regType),
        ]],
        sst: ['', sstValidator],
        tourismTaxRegNo: ['', tourismTaxValidator],
        msicCode: ['', [Validators.required, msicValidator]],
        businessDescription: ['', Validators.required],
        // False when the business is not SST-registered: e-Invoices then
        // carry NA, and no SST number is required.
        sstRegistered: [true],
        // CertEX — Certified Exporter authorisation number. Optional: only
        // certified exporters under an FTA have one. When present it is emitted
        // as <cac:AdditionalAccountID schemeAgencyName="CertEX"> on the
        // supplier party.
        certexNo: ['', certexValidator],
        phone: ['', [Validators.required, phoneValidator]],
        email: ['', [Validators.required, emailValidator]],
        addLine1: ['', Validators.required],
        addLine2: [''],
        addLine3: [''],
        city: ['', Validators.required],
        state: ['', Validators.required],
        postcode: ['', [Validators.required, postcodeValidator]],
        country: ['MYS', Validators.required],
    });

    // ── Invoice settings ──────────────────────────────────────────
    invoiceForm = this.fb.group({
        defaultCurrency: ['MYR'],
        invoicePrefix: ['INV'],
        invoiceNumberFormat: ['PREFIX-YYYY-NNNN'],
        defaultTaxType: ['01'],
        defaultTaxRate: ['10'],
        defaultPaymentTerms: ['30'],
        defaultPaymentMode: ['03'],
        digitalSignature: [false],
        autoValidateLhdn: [true],
    });

    readonly registrationTypes = [
    { value: 'BRN', label: 'Business Registration Number (BRN)' },
    { value: 'NRIC', label: 'NRIC (Individual)' },
    { value: 'PASSPORT', label: 'Passport Number' },
    { value: 'ARMY', label: 'Army / Police Number' },
    ];

    readonly numberFormats = [
        { value: 'PREFIX-YYYY-NNNN', label: 'INV-2024-0001' },
        { value: 'PREFIX-YYYYMM-NNNN', label: 'INV-202401-0001' },
        { value: 'PREFIX-NNNN', label: 'INV-0001' },
        { value: 'YYYYMMDD-NNNN', label: '20240115-0001' },
    ];

    /**
     * The number the next invoice will get with the format and prefix as
     * chosen here (before saving): asked from the server, which knows the
     * numbers already used this period; worked out here if it cannot be asked.
     */
    readonly nextNumberPreview = signal('');

    private refreshNextNumber() {
        const format = String(this.invoiceForm.get('invoiceNumberFormat')?.value || 'PREFIX-YYYY-NNNN');
        const prefix = String(this.invoiceForm.get('invoicePrefix')?.value || 'INV').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10) || 'INV';
        const d = new Date(Date.now() + 8 * 3600_000).toISOString();          // the Malaysian date
        const yyyy = d.slice(0, 4), mm = d.slice(5, 7), dd = d.slice(8, 10);
        const local = format === 'PREFIX-YYYYMM-NNNN' ? `${prefix}-${yyyy}${mm}-0001`
            : format === 'PREFIX-NNNN' ? `${prefix}-0001`
            : format === 'YYYYMMDD-NNNN' ? `${yyyy}${mm}${dd}-0001`
            : `${prefix}-${yyyy}-0001`;
        this.nextNumberPreview.set(local);
        this.invoiceSvc.getNextInvoiceNumber('01', { format, prefix }).subscribe({
            next: (r) => { if (r?.invoiceNumber) this.nextNumberPreview.set(r.invoiceNumber); },
            error: () => { /* keep the local preview */ },
        });
    }

    constructor() {
        // The NEXT sample follows the format and prefix as they are changed.
        this.invoiceForm.valueChanges.pipe(
            startWith(this.invoiceForm.value),
            map((v: any) => `${v.invoiceNumberFormat}|${v.invoicePrefix}`),
            distinctUntilChanged(), debounceTime(300), takeUntilDestroyed(),
        ).subscribe(() => this.refreshNextNumber());

        // Each time Invoice Defaults is opened (e.g. after uploading a
        // certificate on the MyInvois API tab), check whether signing can be on.
        effect(() => {
            if (this.activeSection() === 'invoice' && this.isAdmin()) untracked(() => this.loadSigning());
        });
        // Changing the default tax moves the rate to one that belongs to it
        // (sales tax 10%, service tax 8%, exempt 0%), as on the invoice form.
        this.invoiceForm.get('defaultTaxType')?.valueChanges.subscribe((t) => {
            const ctl = this.invoiceForm.get('defaultTaxRate');
            const rate = Number(ctl?.value);
            const next = rateForType(String(t), rate);
            if (next !== rate) ctl?.setValue(String(next));
        });
        // Browser only (the app also renders on the server): follow the scroll
        // so the nav highlights the section being read.
        afterNextRender(() => {
            const host = this.host.nativeElement as HTMLElement;
            this.scroller = host.closest('.page-content') as HTMLElement | null;
            const target: HTMLElement | Window = this.scroller ?? window;
            const onScroll = () => this.onScroll();
            target.addEventListener('scroll', onScroll, { passive: true });
            window.addEventListener('resize', onScroll, { passive: true });
            this.destroyRef.onDestroy(() => {
                target.removeEventListener('scroll', onScroll);
                window.removeEventListener('resize', onScroll);
                clearTimeout(this.navTimer);
            });
            this.spy();
            // Opened from a "Connect now" button: /profile?section=lhdn.
            const section = this.route.snapshot.queryParamMap.get('section') as Section | null;
            if (section && ['profile', 'company', 'invoice', 'lhdn'].includes(section)) {
                setTimeout(() => this.scrollTo(section), 300);
            }
        });
    }

    ngOnInit() {
        this.loadProfile();
        this.loadCompany();

        // Keep the mirrored scheme in sync, then re-check the number against
        // the newly-selected format (a BRN and an NRIC have different rules).
        this.companyForm.get('registrationType')!.valueChanges.subscribe((v) => {
            this.regType = v ?? 'BRN';
            this.companyForm.get('registrationNo')?.updateValueAndValidity();
        });
    }

    // ── Digital signature: allowed only with a usable certificate ───
    loadSigning() {
        this.invoiceSvc.getLhdnConnection().subscribe({
            next: (c) => this.applySigning(signingState(c)),
            error: () => this.applySigning({ ready: false, reason: 'Could not check the signing certificate. Open the MyInvois API tab to see it.' }),
        });
    }

    private applySigning(state: { ready: boolean; reason: string }) {
        this.signing.set(state);
        // Without a certificate nothing is signed, so the switch shows off;
        // saving then stores off too.
        const ctl = this.invoiceForm.get('digitalSignature');
        if (!state.ready && ctl?.value) {
            ctl.setValue(false);
            ctl.markAsDirty();
        }
    }

    // ── Load user profile ─────────────────────────────────────────
    loadProfile() {
        this.http.get<any>(`${this.api}/auth/me`).subscribe({
            next: (user) => {
                const parts = (user.name || '').split(' ');
                this.profileForm.patchValue({
                    firstName: parts[0] || '',
                    lastName:  parts.slice(1).join(' ') || '',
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
                // Set the mirror before patching: loadCompany() may resolve
                // before the valueChanges subscription is attached.
                this.regType = c.registration_type || 'BRN';
                this.companyForm.patchValue({
                    name: c.name, tin: c.tin,
                    registrationType: c.registration_type,
                    registrationNo:   c.registration_no,
                    sst: c.sst || '',
                    sstRegistered: c.sst_registered ?? !!(c.sst && c.sst !== 'NA'),
                    tourismTaxRegNo: c.tourism_tax_registration_no || '',
                    msicCode: c.msic_code || '', businessDescription: c.business_description || '',
                    certexNo: c.certex_no || '',
                    phone: c.phone || '', email: c.email || '',
                    addLine1: c.add_line1 || '', addLine2: c.add_line2 || '',
                    addLine3: c.add_line3 || '', city: c.city || '',
                    state: c.state || '', postcode: c.postcode || '',
                    country: c.country || 'MYS',
                });
                // Show the invoice defaults that are saved, not the built-in ones.
                const inv = c.invoice_settings || {};
                const saved: Record<string, any> = {};
                for (const k of Object.keys(this.invoiceForm.controls)) {
                    if (inv[k] === undefined || inv[k] === null) continue;
                    saved[k] = typeof inv[k] === 'number' ? String(inv[k]) : inv[k];
                }
                // emitEvent false: the saved rate is shown as it is, not moved
                // to suit the saved tax type.
                this.invoiceForm.patchValue(saved, { emitEvent: false });
                // The signing check may have finished first: keep it in force.
                const sg = this.signing();
                if (sg) this.applySigning(sg);
                this.companyLoaded.set(true);
                this.tour.offer('profile');
            },
            error: () => this.tour.offer('profile'),
        });
    }

    selectMsic(code: string) {
        this.companyForm.patchValue({ msicCode: code });
        this.msicOpen = false;
        this.msicSearch = '';
    }

    // ── Save profile ──────────────────────────────────────────────
    saveProfile() {
        this.profileForm.markAllAsTouched();
        if (this.profileForm.invalid) 
            return;

        this.savingProfile.set(true); 
        this.clearMessages();

        const { firstName, lastName } = this.profileForm.value;
        const name = `${firstName} ${lastName}`.trim();

        this.http.patch<any>(`${this.api}/user/profile`, { name }).subscribe({
            next: () => { 
                this.savingProfile.set(false); 
                const current = this.auth.currentUser();
                if (current) {
                    const updated = { ...current, name };
                    localStorage.setItem('user', JSON.stringify(updated));
                    this.auth.currentUser.set(updated);
                }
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

        this.savingCompany.set(true); 
        this.clearMessages();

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

    scrollTo(section: Section) {
        this.activeSection.set(section);
        this.revealActiveChip();
        const el = document.getElementById(`section-${section}`);
        if (!el) return;
        // Hold the clicked item until the smooth scroll settles; otherwise the
        // spy would flick through every section passed on the way.
        this.navScrolling = true;
        this.releaseNavSoon(900);       // also releases when there is nothing to scroll
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    private onScroll() {
        if (this.navScrolling) { this.releaseNavSoon(150); return; }
        this.spy();
    }

    private releaseNavSoon(ms: number) {
        clearTimeout(this.navTimer);
        this.navTimer = setTimeout(() => { this.navScrolling = false; }, ms);
    }

    /**
     * The section being read is the last one whose top has passed a line a
     * little below the top of the scrolling area. At the very bottom the last
     * section wins, since a short last section may never reach that line.
     */
    private spy() {
        const sections: Section[] = ['profile', 'company', 'invoice', 'lhdn'];
        const present = sections
            .map((id) => ({ id, el: document.getElementById(`section-${id}`) }))
            .filter((s): s is { id: Section; el: HTMLElement } => !!s.el);
        if (!present.length) return;

        const sc = this.scroller;
        const top = sc ? sc.getBoundingClientRect().top : 0;
        const height = sc ? sc.clientHeight : window.innerHeight;
        const line = top + Math.min(160, height * 0.3);

        let current = present[0].id;
        for (const s of present) {
            if (s.el.getBoundingClientRect().top <= line) current = s.id;
        }
        const atBottom = sc
            ? sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 4
            : window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 4;
        if (atBottom && (sc ? sc.scrollTop : window.scrollY) > 0) current = present[present.length - 1].id;

        if (current !== this.activeSection()) {
            this.activeSection.set(current);
            this.revealActiveChip();
        }
    }

    /** On a narrow screen the nav is a sideways row: keep the highlighted chip in view. */
    private revealActiveChip() {
        setTimeout(() => {
            const host = this.host.nativeElement as HTMLElement;
            const nav = host.querySelector('.profile-nav nav') as HTMLElement | null;
            const chip = nav?.querySelector('.nav-item.active') as HTMLElement | null;
            if (!nav || !chip || nav.scrollWidth <= nav.clientWidth) return;
            const left = chip.offsetLeft - (nav.clientWidth - chip.offsetWidth) / 2;
            nav.scrollTo({ left: Math.max(0, left), behavior: 'smooth' });
        });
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

    /** Message for a company field, shown only once the user has left it. */
    err2(n: string) { return errorMessageOf(this.f2(n)); }

    /** True when a company field is filled in correctly — drives the green tick. */
    ok2(n: string) {
        const c = this.f2(n);
        return !!c && c.valid && c.touched && !!String(c.value ?? '').trim();
    }
}

/** Can documents be signed now? With the reason when they cannot. */
export const signingState = (c: LhdnConnection | null | undefined): { ready: boolean; reason: string } => {
    const s = c?.signing;
    if (!s) return { ready: false, reason: 'Could not check the signing certificate.' };
    if (s.mode === 'off') return { ready: false, reason: 'Signing is turned off on the server (LHDN_SIGN=off).' };
    const cert = s.certificate;
    if (!cert?.configured) return { ready: false, reason: 'Upload your X.509 certificate under MyInvois API to turn this on.' };
    const problem = (cert as any).problems?.[0] || (cert.valid === false ? 'it has expired or cannot be read' : '');
    if (problem) return { ready: false, reason: `Your certificate cannot be used: ${problem}. Replace it under MyInvois API.` };
    return { ready: true, reason: '' };
};
