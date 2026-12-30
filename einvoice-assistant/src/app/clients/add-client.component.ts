// frontend/src/app/clients/add-client.component.ts
import { Component, EventEmitter, Input, OnInit, Output, signal, computed, inject } from '@angular/core';
import { LhdnStatusService } from '../core/lhdn-status/lhdn-status.service';
import { DigitsOnlyDirective } from '../core/validators/digits-only.directive';
import { CommonModule } from '@angular/common';
import { ReactiveFormsModule, FormBuilder, Validators, FormsModule } from '@angular/forms';
import {
  tinValidator, registrationValidator, sstValidator, phoneValidator,
  emailValidator, msicValidator, errorMessageOf,
} from '../core/validators/lhdn.validators';
import { postcodeForCountry } from '../core/validators/postcodes';
import { Router, RouterModule, ActivatedRoute } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { LhdnLookupService } from '../core/services/lhdn-lookup.service';
import { LhdnCodePipe } from '../core/services/lhdn-code.pipe';
import { ClientMatch, SuggestionsService } from '../core/services/suggestions.service';

/** Values to start the form with, e.g. what was read off a receipt. */
export interface ClientPrefill {
    category?: string; name?: string; tin?: string;
    registrationType?: string; registrationNo?: string; sst?: string;
    phone?: string; email?: string;
    addLine1?: string; addLine2?: string; addLine3?: string;
    city?: string; state?: string; postcode?: string; country?: string;
    notes?: string;
}

@Component({
    selector: 'app-add-client',
    standalone: true,
    imports: [CommonModule, ReactiveFormsModule, RouterModule, FormsModule, DigitsOnlyDirective],
    templateUrl: './add-client.component.html',
    styleUrls: ['./add-client.component.css'],
})
export class AddClientComponent implements OnInit {
    /**
     * Embedded: shown in a panel on Create Invoice instead of as its own page.
     * Saving or cancelling then reports back through `saved` / `cancelled`
     * rather than navigating, so the invoice being written is kept.
     */
    @Input() embedded = false;
    @Input() prefill: ClientPrefill | null = null;
    /** 'supplier' for the seller on a self-billed invoice: foreign sellers use EI00000000030, and General Public is not allowed. */
    @Input() side: 'buyer' | 'supplier' = 'buyer';
    /** Embedded: the client to edit (none = a new one). */
    @Input() editClientId: number | null = null;
    /** Where the panel is open: on an invoice (a new client is selected there) or on the Clients page. */
    @Input() context: 'invoice' | 'clients' = 'invoice';
    @Output() saved = new EventEmitter<{ id: number; name: string }>();
    @Output() cancelled = new EventEmitter<void>();
    /** Embedded in the invoice form: the user chose an existing client instead. */
    @Output() useExisting = new EventEmitter<{ id: number; name: string }>();

    // ── Already a client? ─────────────────────────────────────────
    // The same TIN or registration number (exact), or a similar name (the
    // ai-service), checked when the user leaves those fields.
    private readonly suggest = inject(SuggestionsService);
    duplicate = signal<ClientMatch | null>(null);
    private duplicateDismissed = new Set<number>();

    checkDuplicate() {
        const v = this.form.getRawValue();
        if (!v.name && !v.tin && !v.registrationNo) { this.duplicate.set(null); return; }
        this.suggest.matchClient({ name: v.name, tin: v.tin, regNo: v.registrationNo, excludeId: this.clientId }).subscribe({
            next: (m) => this.duplicate.set(m.find((x) => !this.duplicateDismissed.has(x.id)) ?? null),
            error: () => {},
        });
    }

    useDuplicate() {
        const d = this.duplicate();
        if (!d) return;

        // Prevent accidental loss of unsaved changes.
        if (this.embedded && this.form.dirty) {
            const confirmed = window.confirm(
                `You have unsaved changes. Continuing will discard them. ` +
                `Do you want to open ${d.name}?`
            );

            if (!confirmed) return;
        }

        // Record feedback only after confirmation.
        this.suggest.feedback(
            'client_match',
            d.name,
            'picked',
            d.reason
        );

        if (this.embedded) {
            this.useExisting.emit({
                id: d.id,
                name: d.name
            });
        } else {
            window.open(
                this.router.serializeUrl(
                    this.router.createUrlTree(['/clients', d.id, 'edit'])
                ),
                '_blank',
                'noopener'
            );
        }
    }

    dismissDuplicate() {
        const d = this.duplicate();
        if (!d) return;
        this.suggest.feedback('client_match', d.name, 'dismissed', d.reason);
        this.duplicateDismissed.add(d.id);
        this.duplicate.set(null);
    }

    loading  = signal(false);
    error    = signal('');
    editMode = false;
    clientId: number | null = null;

    msicSearch = '';
    msicOpen   = false;

    private readonly api = '/api/clients';
    readonly lhdn = inject(LhdnLookupService);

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
        const code = this.form.get('msicCode')?.value;
        if (!code) return 'Select MSIC code…';
        return `${code} — ${this.lhdn.getMsic(code)}`;
    }

    /** The four LHDN general TINs, used to detect an auto-set placeholder. */
    private static readonly GENERAL_TIN_SET = new Set([
        'EI00000000010', 'EI00000000020', 'EI00000000030', 'EI00000000040',
    ]);

    readonly categories = [
        {
            value: 'company',
            label: 'Company',
            icon: 'business',
            desc: 'Malaysian registered company (Sdn Bhd, Bhd, etc.)',
            idTypes: ['BRN'],
            tinRequired: true, regRequired: true,
            generalTin: null,
        },
        {
            value: 'individual',
            label: 'Individual',
            icon: 'person',
            desc: 'Malaysian individual (sole proprietor or personal)',
            idTypes: ['NRIC', 'ARMY'],
            tinRequired: true, regRequired: true,
            generalTin: null,
        },
        {
            value: 'general_public',
            label: 'General Public',
            icon: 'groups',
            desc: 'B2C — buyer not requesting an individual e-Invoice. TIN auto-set to EI00000000010.',
            idTypes: [],
            tinRequired: false, regRequired: false,
            generalTin: 'EI00000000010',
        },
        {
            value: 'foreign_company',
            label: 'Foreign Company',
            icon: 'location_city',
            desc: 'Non-Malaysian entity. TIN auto-set to EI00000000020 (buyer) '
                + 'or EI00000000030 when used as a supplier on a self-billed document.',
            idTypes: ['BRN', 'PASSPORT'],
            // LHDN takes "NA" when a foreign business has no registration number to give.
            tinRequired: false, regRequired: false, showReg: true,
            generalTin: 'EI00000000020',
            supplierTin: 'EI00000000030',
        },
        {
            value: 'foreign_individual',
            label: 'Foreign Individual',
            icon: 'person_pin',
            desc: 'Non-Malaysian individual. TIN auto-set to EI00000000020 (buyer) '
                + 'or EI00000000030 when used as a supplier on a self-billed document.',
            idTypes: ['PASSPORT'],
            tinRequired: false, regRequired: true,
            generalTin: 'EI00000000020',
            supplierTin: 'EI00000000030',
        },
        {
            value: 'exempted',
            label: 'Government / Exempt Body',
            icon: 'gpp_maybe',
            desc: 'Government department, statutory or local authority, or exempt institution '
                + 'with no assigned TIN. TIN auto-set to EI00000000040.',
            idTypes: ['NRIC', 'BRN', 'PASSPORT'],
            tinRequired: false, regRequired: false,
            generalTin: 'EI00000000040',
        },
    ];

    form: any;

    // Computed helpers. The category is mirrored into a signal so these
    // update when it changes (a computed cannot see a form value by itself).
    private category = signal('company');
    selectedCat = computed(() =>
        this.categories.find(c => c.value === this.category()) ?? this.categories[0]
    );
    /** General Public names nobody, so it cannot be the seller on a self-billed invoice. */
    categoryOptions = computed(() =>
        this.side === 'supplier' ? this.categories.filter(c => c.value !== 'general_public') : this.categories
    );
    /** The general TIN a category uses on this side of the invoice. */
    generalTinOf(cat: { generalTin: string | null; supplierTin?: string }): string | null {
        return this.side === 'supplier' && cat.supplierTin ? cat.supplierTin : cat.generalTin;
    }

    showTIN = computed(() => this.selectedCat().tinRequired);
    /** General Public: LHDN fixes the whole party, so only the category is chosen. */
    isGeneralPublic = computed(() => this.selectedCat().value === 'general_public');

    readonly lhdnStatus = inject(LhdnStatusService);

    /** Find TIN: LHDN's Search Taxpayer's TIN, from the ID type and number. */
    canFindTin = computed(() => this.showTIN() && this.idTypes().length > 0);
    findingTin = signal(false);
    tinSearch = signal<{ found: boolean; message: string } | null>(null);
    /** The TIN the last Find TIN filled in: cleared again if a later search finds nothing. */
    private foundTin = '';
    findTin(): void {
        this.tidyIdNumber();
        const idType = String(this.form.get('registrationType')?.value || '').toUpperCase();
        const idValue = String(this.form.get('registrationNo')?.value || '').trim();
        if (!idValue || idType === 'NA') {
            this.form.get('registrationNo')?.markAsTouched();
            this.tinSearch.set({ found: false, message: 'Enter the ID type and number below first; LHDN finds the TIN from them.' });
            return;
        }
        this.findingTin.set(true);
        this.tinSearch.set(null);
        this.http.get<{ message: string; data: { found: boolean; tin: string | null } }>(
            `${this.api}/find-tin`, { params: { idType, idValue } },
        ).subscribe({
            next: (res) => {
                this.findingTin.set(false);
                if (res.data?.found && res.data.tin) {
                    const ctrl = this.form.get('tin');
                    ctrl?.setValue(res.data.tin);
                    this.foundTin = res.data.tin;
                    ctrl?.markAsTouched();
                    this.tinSearch.set({ found: true, message: `Found by LHDN from the ${idType === 'BRN' ? 'registration' : idType === 'NRIC' ? 'MyKad' : idType.toLowerCase()} number.` });
                    this.checkDuplicate();
                } else {
                    const ctrl = this.form.get('tin');
                    if (this.foundTin && ctrl?.value === this.foundTin) ctrl.setValue('');
                    this.foundTin = '';
                    this.tinSearch.set({ found: false, message: res.message });
                }
            },
            error: (e) => {
                this.findingTin.set(false);
                this.tinSearch.set({ found: false, message: e?.error?.message || 'LHDN did not answer the TIN search. Try again in a moment, or type the TIN yourself.' });
            },
        });
    }
    /**
     * A category whose client has their own TIN, which LHDN must confirm before
     * the client is saved: without a MyInvois connection it cannot be (General
     * Public, foreign and government clients use a general TIN and need no check).
     */
    needsLhdnCheck = computed(() => this.lhdnStatus.blocked() && !this.generalTinOf(this.selectedCat()));
    /** New clients only: on an edit, a changed phone or address still saves (the server checks a changed TIN). */
    lhdnBlocksSave(): boolean {
        const tin = String(this.form.get('tin')?.value ?? '').trim().toUpperCase();
        // A person saved without a TIN (sent as EI00000000010) needs no check either.
        return this.needsLhdnCheck() && !this.editMode && !!tin && !tin.startsWith('EI0000');
    }
    /** The ID fields are shown when required, or optional but useful (a foreign company's BRN). */
    showRegForm = computed(() => this.selectedCat().regRequired || !!(this.selectedCat() as any).showReg);
    regRequired = computed(() => this.selectedCat().regRequired);
    idTypes = computed(() => this.selectedCat().idTypes);

    constructor(
        private fb: FormBuilder,
        private http: HttpClient,
        private router: Router,
        private route: ActivatedRoute,
    ) {
        this.form = this.fb.group({
            category: ['company', Validators.required],
            name: ['', [Validators.required, Validators.minLength(2)]],
            tin: ['', [Validators.required, tinValidator]],
            registrationType:['BRN', Validators.required],
            // The identity format depends on the scheme chosen above, so the
            // validator reads the sibling control rather than hardcoding BRN.
            registrationNo: ['', [
                Validators.required,
                registrationValidator(() => this.form?.get('registrationType')?.value),
            ]],
            sst: ['', sstValidator],
            msicCode: ['', msicValidator],
            // LHDN rejects spaces and hyphens in phone numbers (CF401/CF403/CF410).
            // The previous pattern allowed both, so bad numbers reached submission.
            phone: ['', [Validators.required, phoneValidator]],
            // Required: the buyer's e-Invoice is sent to it, and the
            // pre-submission check asks for it (not for General Public).
            email: ['', [Validators.required, emailValidator]],
            notes: [''],
            addLine1: ['', Validators.required],
            addLine2: [''],
            addLine3: [''],
            city: ['', Validators.required],
            state: ['', Validators.required],
            // The format follows the country chosen below (5 digits for Malaysia).
            postcode: ['', postcodeForCountry('country')],
            country: ['', Validators.required],
        });
        // A Find TIN result belongs to the TIN and ID it was found for: typing
        // over either clears it (setting the TIN found happens before the result).
        for (const name of ['tin', 'registrationNo', 'registrationType']) {
            this.form.get(name)?.valueChanges.subscribe(() => this.tinSearch.set(null));
        }
    }

    selectMsic(code: string) {
        this.form.patchValue({ msicCode: code });
        this.msicOpen   = false;
        this.msicSearch = '';
    }

    ngOnInit() {
        this.clientId = this.embedded
            ? this.editClientId
            : this.route.snapshot.params['id'] ? +this.route.snapshot.params['id'] : null;
        this.editMode = !!this.clientId;

        if (this.editMode) {
            this.http.get<any>(`${this.api}/${this.clientId}`).subscribe({
            next: (res) => {
                this.form.patchValue({
                    ...res.data,
                    addLine1: res.data.add_line1,
                    addLine2: res.data.add_line2,
                    addLine3: res.data.add_line3,
                    registrationType: res.data.registration_type,
                    registrationNo: res.data.registration_no,
                    msicCode: res.data.msic_code,
                });

                this.syncAddress();
            },
            error: () => this.error.set('Failed to load client.')
            });
        }

        // The postcode format depends on the country, so re-check it when the country changes.
        this.form.get('country').valueChanges.subscribe(() => {
            this.syncAddress();
        });

        // When category changes update id type default
        // Changing the ID scheme changes which format the number must match.
        this.form.get('registrationType')?.valueChanges.subscribe(() => {
            this.tidyIdNumber();
            this.form.get('registrationNo')?.updateValueAndValidity();
        });

        this.form.get('category')?.valueChanges.subscribe((cat: string) => {
            this.category.set(cat);
            const catDef = this.categories.find(c => c.value === cat);
            if (catDef?.idTypes.length) {
                this.form.get('registrationType')?.setValue(catDef.idTypes[0]);
            }
            const tinCtrl = this.form.get('tin');

            // Auto-set the correct general TIN for categories that use one.
            // The four codes are NOT interchangeable: 010 = general public,
            // 020 = foreign buyer, 030 = foreign supplier, 040 = government /
            // exempt body. Using the wrong one misstates the transaction.
            const generalTin = catDef ? this.generalTinOf(catDef) : null;
            if (generalTin) {
                tinCtrl?.setValue(generalTin);
            } else if (AddClientComponent.GENERAL_TIN_SET.has(tinCtrl?.value)) {
                // Leaving an auto-set category: clear the placeholder so the
                // user supplies a real TIN rather than inheriting the last one.
                tinCtrl?.setValue('');
            }

            // Rebuild the validator list. setValidators REPLACES the array, so
            // the format validator must be re-attached every time — dropping it
            // here would let a malformed TIN through for the rest of the session.
            tinCtrl?.setValidators(
                catDef?.tinRequired
                    ? [Validators.required, tinValidator]
                    : [tinValidator],
            );
            tinCtrl?.updateValueAndValidity({ emitEvent: false });

            // Registration number follows the category too.
            const regCtrl = this.form.get('registrationNo');
            regCtrl?.setValidators(
                catDef?.regRequired
                    ? [Validators.required, registrationValidator(() => this.form?.get('registrationType')?.value)]
                    : [registrationValidator(() => this.form?.get('registrationType')?.value)],
            );
            regCtrl?.updateValueAndValidity({ emitEvent: false });

            // General Public: the name is fixed, and contact and address are
            // not asked for (LHDN fixes them as "NA"). Leaving it restores them.
            const gp = cat === 'general_public';
            const nameCtrl = this.form.get('name');
            if (gp) nameCtrl?.setValue('General Public');
            else if (nameCtrl?.value === 'General Public') nameCtrl?.setValue('');
            const req: Record<string, any[]> = {
                phone: [Validators.required, phoneValidator],
                email: [Validators.required, emailValidator],
                addLine1: [Validators.required], city: [Validators.required],
                state: [Validators.required], country: [Validators.required],
                postcode: [postcodeForCountry('country')],
            };
            for (const [k, v] of Object.entries(req)) {
                const c = this.form.get(k);
                c?.setValidators(gp ? [] : v);
                c?.updateValueAndValidity({ emitEvent: false });
            }
        });

        if (this.prefill) this.applyPrefill(this.prefill);
    }

    private syncAddress(): void {
        const code = this.form.get('country').value;
        const state = this.form.get('state');
        const pc = this.form.get('postcode');

        let next = '';

        if (!code) {
            next = '';
        } else if (code !== 'MYS') {
            // Overseas address
            next = '17';
        } else {
            // Malaysia: retain valid Malaysian states only
            next = /^(0[1-9]|1[0-6])$/.test(state.value)
                ? state.value
                : '';
        }

        if (state.value !== next) {
            state.setValue(next, { emitEvent: false });
        }

        // Revalidate postcode according to the selected country
        pc.updateValueAndValidity({ emitEvent: false });

        if (pc.value && pc.invalid) {
            pc.markAsTouched();
        }
    }

    /**
     * LHDN matches a MyKad or army number only as plain digits, so
     * 040821-10-0604 becomes 040821100604 when the field is left.
     */
    tidyIdNumber(): void {
        const type = String(this.form.get('registrationType')?.value || '').toUpperCase();
        const ctrl = this.form.get('registrationNo');
        if (!ctrl || !['NRIC', 'ARMY'].includes(type)) return;
        const tidy = String(ctrl.value ?? '').replace(/[\s-]/g, '');
        if (tidy !== ctrl.value) ctrl.setValue(tidy);
    }

    /**
     * Starts the form from known values. The category goes first, since
     * changing it resets the TIN; then the rest. Filled-in fields are marked
     * touched so a value in the wrong format is flagged straight away.
     */
    private applyPrefill(p: ClientPrefill) {
        const { category, ...rest } = p;
        if (category && this.categoryOptions().some(c => c.value === category)) {
            this.form.get('category')?.setValue(category);
        }
        const values = Object.fromEntries(Object.entries(rest).filter(([, v]) => v != null && String(v).trim() !== ''));
        this.form.patchValue(values);
        this.syncAddress();
        for (const k of Object.keys(values)) this.form.get(k)?.markAsTouched();
    }

    selectCategory(cat: string) {
        this.form.get('category')?.setValue(cat);
    }

    submit() {
        this.tidyIdNumber();
        this.form.markAllAsTouched();
        if (this.form.invalid) {
            // Say why nothing happened, and bring the first problem into view.
            this.error.set('Some fields still need filling in or correcting. They are marked in red.');
            setTimeout(() => {
                const el = document.querySelector('.field-input-err, .ng-invalid.field-input') as HTMLElement | null;
                el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                el?.focus?.();
            });
            return;
        }

        this.loading.set(true);
        this.error.set('');

        const payload = this.form.value;
        const req = this.editMode
            ? this.http.put<any>(`${this.api}/${this.clientId}`, payload)
            : this.http.post<any>(this.api, payload);

        req.subscribe({
            next: (res: any) => {
                this.loading.set(false);
                if (this.embedded) {
                    this.saved.emit({ id: Number(res?.data?.id), name: payload.name });
                    return;
                }
                this.router.navigate(['/clients']);
            },
            error: (err: any) => {
                this.loading.set(false);
                this.error.set(err.error?.message || 'Failed to save client.');
            }
        });
    }

    cancel() {
        if (this.embedded) { this.cancelled.emit(); return; }
        this.router.navigate(['/clients']);
    }

    f(n: string) { 
        return this.form.get(n); 
    }

    inv(n: string) { 
        const c = this.f(n); return c?.invalid && c?.touched; 
    }

    /** Message for a field, shown only once the user has left it. */
    err(n: string) { return errorMessageOf(this.f(n)); }

    /** True when a field has been filled in correctly — drives the green tick. */
    ok(n: string) {
        const c = this.f(n);
        return !!c && c.valid && c.touched && !!String(c.value ?? '').trim();
    }
}