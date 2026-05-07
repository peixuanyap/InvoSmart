// frontend/src/app/clients/add-client.component.ts
import { Component, OnInit, signal, computed, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ReactiveFormsModule, FormBuilder, Validators, FormsModule } from '@angular/forms';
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

    readonly categories = [
        {
            value: 'company',
            label: 'Company',
            icon: 'business',
            desc: 'Malaysian registered company (Sdn Bhd, Bhd, etc.)',
            idTypes: ['BRN'],
            tinRequired: true, regRequired: true,
        },
        {
            value: 'individual',
            label: 'Individual',
            icon: 'person',
            desc: 'Malaysian individual (sole proprietor or personal)',
            idTypes: ['NRIC', 'ARMY'],
            tinRequired: true, regRequired: true,
        },
        {
            value: 'general_public',
            label: 'General Public',
            icon: 'groups',
            desc: 'B2C — buyer not requesting individual invoice. TIN auto-set to EI00000000010.',
            idTypes: [],
            tinRequired: false, regRequired: false,
        },
        {
            value: 'foreign_company',
            label: 'Foreign Company',
            icon: 'location_city',
            desc: 'Foreign registered company (non-Malaysian entity)',
            idTypes: ['BRN'],
            tinRequired: false, regRequired: true,
        },
        {
            value: 'foreign_individual',
            label: 'Foreign Individual',
            icon: 'person_pin',
            desc: 'Non-Malaysian individual',
            idTypes: ['PASSPORT'],
            tinRequired: false, regRequired: true,
        },
        {
            value: 'exempted',
            label: 'Exempted Person',
            icon: 'gpp_maybe',
            desc: 'Buyer with income/activity exempted from e-Invoice. TIN auto-set to EI00000000010.',
            idTypes: ['NRIC', 'BRN', 'PASSPORT'],
            tinRequired: false, regRequired: false,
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
            tin: ['', Validators.required],
            registrationType:['BRN', Validators.required],
            registrationNo: ['', Validators.required],
            sst: [''],
            msicCode: [''],
            phone: ['', [ Validators.required, Validators.pattern(/^\+?[0-9\s\-]{8,15}$/)]],
            email: ['', [Validators.email]],
            notes: [''],
            addLine1: ['', Validators.required],
            addLine2: [''],
            addLine3: [''],
            city: ['', Validators.required],
            state: ['', Validators.required],
            postcode: ['', [ Validators.required, Validators.pattern(/^\d{5}$/)]],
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
        this.form.get('category')?.valueChanges.subscribe((cat: String) => {
            const catDef = this.categories.find(c => c.value === cat);
            if (catDef?.idTypes.length) {
                this.form.get('registrationType')?.setValue(catDef.idTypes[0]);
            }
            // Clear TIN for auto-set categories
            if (cat === 'general_public' || cat === 'exempted') {
                this.form.get('tin')?.setValue('EI00000000010');
            } else if (this.form.get('tin')?.value === 'EI00000000010') {
                this.form.get('tin')?.setValue('');
            }

            // Reset TIN validation based on category
            const tinCtrl = this.form.get('tin');
            if (catDef?.tinRequired) {
                tinCtrl?.setValidators(Validators.required);
            } else {
                tinCtrl?.clearValidators();
            }
            tinCtrl?.updateValueAndValidity({ emitEvent: false });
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
}