// frontend/src/app/clients/add-client.component.ts
import { Component, OnInit, signal, computed, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ReactiveFormsModule, FormBuilder, Validators, FormsModule } from '@angular/forms';
import {
  tinValidator, registrationValidator, sstValidator, phoneValidator,
  emailValidator, msicValidator, postcodeValidator, errorMessageOf,
} from '../core/validators/lhdn.validators';
import { Router, RouterModule, ActivatedRoute } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { LhdnLookupService } from '../core/services/lhdn-lookup.service';
import { LhdnCodePipe } from '../core/services/lhdn-code.pipe';

@Component({
    selector: 'app-add-client',
    standalone: true,
    imports: [CommonModule, ReactiveFormsModule, RouterModule, FormsModule],
    templateUrl: './add-client.component.html',
    styleUrls: ['./add-client.component.css'],
})
export class AddClientComponent implements OnInit {
    loading  = signal(false);
    error    = signal('');
    editMode = false;
    clientId: number | null = null;

    msicSearch = '';
    msicOpen   = false;

    private readonly api = 'http://localhost:5001/api/clients';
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
            tinRequired: false, regRequired: true,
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

    // Computed helpers
    selectedCat = computed(() =>
        this.categories.find(c => c.value === this.form.get('category')?.value) ?? this.categories[0]
    );

    showTIN = computed(() => this.selectedCat().tinRequired);
    showRegForm = computed(() => this.selectedCat().regRequired);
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
            email: ['', [Validators.required, emailValidator]],
            notes: [''],
            addLine1: ['', Validators.required],
            addLine2: [''],
            addLine3: [''],
            city: ['', Validators.required],
            state: ['', Validators.required],
            postcode: ['', [Validators.required, postcodeValidator]],
            country: ['', Validators.required],
        });
    }

    selectMsic(code: string) {
        this.form.patchValue({ msicCode: code });
        this.msicOpen   = false;
        this.msicSearch = '';
    }

    ngOnInit() {
        this.clientId = this.route.snapshot.params['id'] ? +this.route.snapshot.params['id'] : null;
        this.editMode = !!this.clientId;

        if (this.editMode) {
            this.http.get<any>(`${this.api}/${this.clientId}`).subscribe({
            next: (res) => this.form.patchValue({
                ...res.data,
                addLine1: res.data.add_line1,
                addLine2: res.data.add_line2,
                addLine3: res.data.add_line3,
                registrationType: res.data.registration_type,
                registrationNo: res.data.registration_no,
                msicCode: res.data.msic_code,
            }),
            error: () => this.error.set('Failed to load client.')
            });
        }

        // When category changes update id type default
        // Changing the ID scheme changes which format the number must match.
        this.form.get('registrationType')?.valueChanges.subscribe(() => {
            this.form.get('registrationNo')?.updateValueAndValidity();
        });

        this.form.get('category')?.valueChanges.subscribe((cat: String) => {
            const catDef = this.categories.find(c => c.value === cat);
            if (catDef?.idTypes.length) {
                this.form.get('registrationType')?.setValue(catDef.idTypes[0]);
            }
            const tinCtrl = this.form.get('tin');

            // Auto-set the correct general TIN for categories that use one.
            // The four codes are NOT interchangeable: 010 = general public,
            // 020 = foreign buyer, 030 = foreign supplier, 040 = government /
            // exempt body. Using the wrong one misstates the transaction.
            if (catDef?.generalTin) {
                tinCtrl?.setValue(catDef.generalTin);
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
        });
    }

    selectCategory(cat: string) {
        this.form.get('category')?.setValue(cat);
    }

    submit() {
        this.form.markAllAsTouched();
        if (this.form.invalid) 
            return;

        this.loading.set(true);
        this.error.set('');

        const payload = this.form.value;
        const req = this.editMode
            ? this.http.put<any>(`${this.api}/${this.clientId}`, payload)
            : this.http.post<any>(this.api, payload);

        req.subscribe({
            next: () => { 
                this.loading.set(false); 
                this.router.navigate(['/clients']); 
            },
            error: (err: any) => {
                this.loading.set(false);
                this.error.set(err.error?.message || 'Failed to save client.');
            }
        });
    }

    cancel() { 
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