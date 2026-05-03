import { Component, OnInit, signal, computed } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule, ReactiveFormsModule, FormBuilder, Validators } from '@angular/forms';
import { Router, RouterModule } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { debounceTime, distinctUntilChanged, Subject } from 'rxjs';

export interface Client {
    id: number;
    category: string;
    name: string;
    tin: string;
    registration_type: string;
    registration_no: string;
    sst: string;
    msic_code: string;
    phone: string;
    email: string;
    city: string;
    state: string;
    country: string;
    total_invoices: number;
    is_active: boolean;

    add_line1?: string;
    add_line2?: string;
    add_line3?: string;
    postcode?: string;
    notes?: string;
}

@Component({
    selector: 'app-clients',
    standalone: true,
    imports: [CommonModule, FormsModule, ReactiveFormsModule, RouterModule],
    templateUrl: './clients.component.html',
    styleUrls: ['./clients.component.css'],
})
export class ClientsComponent implements OnInit {
    loading = signal(true);
    saving = signal(false);
    clients = signal<Client[]>([]);
    stats = signal<any>({ total: 0, companies: 0, individuals: 0, foreign_clients: 0 });
    activeCategory = '';
    error = signal('');
    successMsg = signal('');

    searchQuery = '';
    private searchSubject = new Subject<string>();

    showEdit = signal(false);
    editingClient = signal<Client | null>(null);
    editForm: any;

    private readonly api = 'http://localhost:5001/api/clients';

    readonly categories = [
        { value: '', label: 'All clients' },
        { value: 'company', label: 'Company' },
        { value: 'individual', label: 'Individual' },
        { value: 'general_public', label: 'General Public' },
        { value: 'foreign_company', label: 'Foreign Company' },
        { value: 'foreign_individual', label: 'Foreign Individual' },
        { value: 'exempted', label: 'Exempted' },
    ];

    readonly allCategories = this.categories.filter(c => c.value !== '');

    readonly malaysianStates = [
        'Johor','Kedah','Kelantan','Melaka','Negeri Sembilan','Pahang',
        'Perak','Perlis','Pulau Pinang','Sabah','Sarawak','Selangor',
        'Terengganu','W.P. Kuala Lumpur','W.P. Labuan','W.P. Putrajaya',
    ];

    filteredClients = computed(() => {
        const q = this.searchQuery.toLowerCase();

        return this.clients().filter(c =>
            !q || c.name.toLowerCase().includes(q) ||
            (c.email || '').toLowerCase().includes(q) ||
            (c.tin || '').toLowerCase().includes(q)
        );
    });
    
    constructor(
        private http: HttpClient, 
        private router: Router,
        private fb: FormBuilder,
    ) {
        this.editForm = this.fb.group({
            category: ['', Validators.required],
            name: ['', [Validators.required, Validators.minLength(2)]],
            tin: ['', Validators.required],
            registrationType: ['BRN', Validators.required],
            registrationNo: ['', Validators.required],
            sst: [''],
            msicCode: [''],
            phone: ['', Validators.required],
            email: ['', Validators.email],
            notes: [''],
            addLine1: ['', Validators.required],
            addLine2: [''],
            addLine3: [''],
            city: ['', Validators.required],
            state: ['', Validators.required],
            postcode: ['', Validators.required],
            country: ['Malaysia', Validators.required],
        });
    }
    
    ngOnInit() { 
        this.load(); 
        this.searchSubject.pipe(
            debounceTime(350),
            distinctUntilChanged(),
        ).subscribe(() => this.load());
    }

    onSearchChange(value: string) {
        this.searchQuery = value;
        this.searchSubject.next(value);
    }

    load() {
        this.loading.set(true);
        const params = new URLSearchParams();
            if (this.searchQuery.trim()) params.set('search', this.searchQuery.trim());
            if (this.activeCategory)     params.set('category', this.activeCategory);
            const qs = params.toString() ? `?${params.toString()}` : '';
        
            this.http.get<any>(`${this.api}${qs}`).subscribe({
            next: (res) => {
                this.clients.set(res.data.clients);
                this.stats.set(res.data.stats);
                this.loading.set(false);
            },
            error: () => { this.loading.set(false); this.error.set('Failed to load clients.'); }
        });
    }

    setCategory(cat: string) {
        this.activeCategory = cat;
        this.load();
    }

    addClient() { 
        this.router.navigate(['/clients/add']); 
    }

    openEdit(client: Client) {
        this.editingClient.set(client);
        this.error.set('');
        this.editForm.patchValue({
            category: client.category,
            name: client.name,
            tin: client.tin || '',
            registrationType: client.registration_type || 'BRN',
            registrationNo: client.registration_no || '',
            sst: client.sst || '',
            msicCode: client.msic_code || '',
            phone: client.phone || '',
            email: client.email || '',
            notes: client.notes || '',
            addLine1: client.add_line1 || '',
            addLine2: client.add_line2 || '',
            addLine3: client.add_line3 || '',
            city: client.city || '',
            state: client.state || '',
            postcode: client.postcode || '',
            country: client.country || 'Malaysia',
        }, { emitEvent: false });
        this.showEdit.set(true);
    }
    
    closeEdit() {
        this.showEdit.set(false);
        this.editingClient.set(null);
        this.error.set('');
        this.editForm.markAsUntouched();
    }
    
    submitEdit() {
        this.editForm.markAllAsTouched();
        if (this.editForm.invalid) return;
    
        this.saving.set(true);
        this.error.set('');
    
        this.http.put<any>(`${this.api}/${this.editingClient()?.id}`, this.editForm.value).subscribe({
        next: () => {
            this.saving.set(false);
            this.showEdit.set(false);
            this.editingClient.set(null);
            this.successMsg.set('Client updated successfully.');
            this.load();
            setTimeout(() => this.successMsg.set(''), 3000);
        },
        error: (err: any) => {
            this.saving.set(false);
            this.error.set(err.error?.message || 'Failed to update client.');
        }
        });
    }
    
    isForeignEdit = computed(() =>
        ['foreign_company','foreign_individual'].includes(this.editForm.get('category')?.value ?? '')
    );

    ef(n: string) { 
        return this.editForm.get(n); 
    }

    einv(n: string){ const c = this.ef(n); return c?.invalid && c?.touched; }
    
    initials(name: string): string {
        return (name || '?').split(' ').map(n => n[0]).slice(0, 2).join('').toUpperCase();
    }

    avatarColor(category: string): string {
        const map: Record<string, string> = {
            company: 'av-blue',
            individual: 'av-purple',
            general_public: 'av-gray',
            foreign_company: 'av-teal',
            foreign_individual: 'av-orange',
            exempted: 'av-amber',
        };
        return map[category] ?? 'av-gray';
    }

    categoryLabel(cat: string): string {
        return this.categories.find(c => c.value === cat)?.label ?? cat;
    }
}