import { Component, OnInit, signal, computed, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule, ReactiveFormsModule, FormBuilder, Validators } from '@angular/forms';
import { Router, RouterModule } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { debounceTime, distinctUntilChanged, Subject } from 'rxjs';
import { LhdnLookupService } from '../core/services/lhdn-lookup.service';
import { TourService } from '../core/tour/tour.service';
import { LhdnCodePipe } from '../core/services/lhdn-code.pipe';
import { AuthService } from '../core/services/auth.service';
import { postcodeForCountry } from '../core/validators/postcodes';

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

    /** LHDN's answer to Validate Taxpayer's TIN: null = not asked (yet). */
    tin_validated?: boolean | null;
    tin_validated_at?: string | null;
    tin_validation_message?: string | null;
}

/** What the client's TIN looks like to LHDN, for the badge. */
export type TinStatus = 'ok' | 'bad' | 'unchecked' | 'general' | 'none';

interface ConfirmState {
    title: string;
    message: string;
    detail: string;
    confirmLabel: string;
    action: () => void;
}

@Component({
    selector: 'app-clients',
    standalone: true,
    imports: [CommonModule, FormsModule, ReactiveFormsModule, RouterModule, LhdnCodePipe],
    templateUrl: './clients.component.html',
    styleUrls: ['./clients.component.css'],
})
export class ClientsComponent implements OnInit {
    loading = signal(true);
    saving = signal(false);
    clients = signal<Client[]>([]);
    stats = signal<any>({ total: 0, companies: 0, individuals: 0, foreign_individual: 0, foreign_company: 0 });
    activeCategory = '';
    error = signal('');
    successMsg = signal('');

    searchQuery = '';
    private searchSubject = new Subject<string>();

    showView = signal(false);
    viewingClient = signal<Client | null>(null);
    viewLoading = signal(false);
    returnToViewAfterEdit = false;

    showEdit = signal(false);
    editingClient = signal<Client | null>(null);
    editForm: any;
    msicSearch = '';
    msicOpen = false;

    /** "Check with LHDN" in the client view. */
    checkingTin = signal(false);
    tinCheckError = signal('');

    confirmState = signal<ConfirmState | null>(null);
    confirmBusy  = signal(false);

    private readonly api = '/api/clients';
    readonly lhdn = inject(LhdnLookupService);

    private auth = inject(AuthService);
    private readonly tour = inject(TourService);   // first-visit tips

    isAdmin = computed(() => {
        const role = this.auth.currentUser()?.role;
        return role === 'admin' || role === 'super_admin';
    });

    showRemoved = signal(false);
    removedClients = signal<Client[]>([]);
    removedLoading = signal(false);
    removedSearch = '';
    private removedSearchSubject = new Subject<string>();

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
        const code = this.editForm.get('msicCode')?.value;
        if (!code) return 'Select MSIC code…';
        return `${code} — ${this.lhdn.getMsic(code)}`;
    }

    filteredClients = computed(() => {
        const q = this.searchQuery.toLowerCase();

        if (!q) return this.clients();

        return this.clients().filter(c =>
            c.name.toLowerCase().includes(q) ||
            (c.email || '').toLowerCase().includes(q) ||
            (c.tin || '').toLowerCase().includes(q) ||
            (c.phone || '').toLowerCase().includes(q) ||
            (c.registration_no || '').toLowerCase().includes(q) ||
            (c.city || '').toLowerCase().includes(q) ||
            (c.sst || '').toLowerCase().includes(q) ||
            this.lhdn.getState(c.state || '').toLowerCase().includes(q) ||
            this.lhdn.getCountry(c.country || '').toLowerCase().includes(q)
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
            phone: ['', [ Validators.required, Validators.pattern(/^\+?[0-9\s\-]{8,15}$/)]],
            email: ['', Validators.email],
            notes: [''],
            addLine1: ['', Validators.required],
            addLine2: [''],
            addLine3: [''],
            city: ['', Validators.required],
            state: ['', Validators.required],
            postcode: ['', postcodeForCountry('country')],
            country: ['', Validators.required],
        });

        // The postcode format depends on the country, so re-check it when the country changes.
        this.editForm.get('country')?.valueChanges.subscribe(() =>
            this.editForm.get('postcode')?.updateValueAndValidity({ emitEvent: false }));

        this.editForm.get('category')?.valueChanges.subscribe((cat: string) => {
            const tinCtrl = this.editForm.get('tin');
            const autoSet = ['general_public', 'exempted'].includes(cat);
            if (autoSet) {
                tinCtrl?.clearValidators();
                tinCtrl?.setValue('EI00000000010', { emitEvent: false });
            } else {
                tinCtrl?.setValidators(Validators.required);
            }
            tinCtrl?.updateValueAndValidity({ emitEvent: false });
        });
    }
    
    ngOnInit() { 
        this.load(); 
        this.searchSubject.pipe(
            debounceTime(350),
            distinctUntilChanged(),
        ).subscribe(() => this.load());

        this.removedSearchSubject.pipe(
            debounceTime(350), distinctUntilChanged()).subscribe(() => this.loadRemoved());

    }

    selectMsic(code: string) {
        this.editForm.patchValue({ msicCode: code });
        this.msicOpen   = false;
        this.msicSearch = '';
    }

    onSearchChange(value: string) {
        this.searchQuery = value;
        this.searchSubject.next(value);
    }

    load() {
        this.loading.set(true);
        const params = new URLSearchParams();
        if (this.searchQuery.trim()) params.set('search', this.searchQuery.trim());
        
        if (this.activeCategory) params.set('category', this.activeCategory);
        const qs = params.toString() ? `?${params.toString()}` : '';
    
        this.http.get<any>(`${this.api}${qs}`).subscribe({
            next: (res) => {
                this.clients.set(res.data.clients);
                this.stats.set(res.data.stats);
                this.loading.set(false);
                this.tour.offer('clients');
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

    openView(client: Client) {
        this.viewingClient.set(client);
        this.tinCheckError.set('');
        this.showView.set(true);
        this.viewLoading.set(true);

        this.http.get<any>(`${this.api}/${client.id}`).subscribe({
            next: (res) => { 
                this.viewingClient.set(res.data); 
                this.viewLoading.set(false); 
            },
            error: () => this.viewLoading.set(false)
        });
    }
 
    tinStatus(c: Client | null | undefined): TinStatus {
        const tin = String(c?.tin ?? '').trim().toUpperCase();
        if (!tin) return 'none';
        if (/^EI0{8}[1-4]0$/.test(tin)) return 'general';      // LHDN's reserved general TINs
        if (c?.tin_validated === true) return 'ok';
        if (c?.tin_validated === false) return 'bad';
        return 'unchecked';
    }

    /** Asks LHDN about this client's TIN now, and shows the answer. */
    checkTin(client: Client) {
        if (this.checkingTin()) return;
        this.checkingTin.set(true);
        this.tinCheckError.set('');
        this.http.post<any>(`${this.api}/${client.id}/verify-tin`, {}).subscribe({
            next: (res) => {
                const v = res.data ?? {};
                const patchOne = (c: Client): Client => c.id === client.id ? { ...c, ...v } : c;
                this.viewingClient.update((c) => c ? patchOne(c) : c);
                this.clients.update((list) => list.map(patchOne));
                this.checkingTin.set(false);
            },
            error: (err) => {
                this.checkingTin.set(false);
                this.tinCheckError.set(err?.error?.message || 'LHDN could not be asked right now. Try again shortly.');
            },
        });
    }

    closeView() { 
        this.showView.set(false); 
        this.viewingClient.set(null); 
    }
 
    openEditFromView() {
        const c = this.viewingClient();
        if (!c) return;

        this.returnToViewAfterEdit = true;
        this.closeView();
        this.openEdit(c);
    }

    openEdit(client: Client) {
        if (!this.showView()) {
            this.returnToViewAfterEdit = false;
        }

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
            country: client.country || '',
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
            const updatedClientId = this.editingClient()?.id;
            const shouldReturnToView = this.returnToViewAfterEdit;

            this.saving.set(false);
            this.showEdit.set(false);
            this.editingClient.set(null);
            this.returnToViewAfterEdit = false;

            this.successMsg.set('Client updated successfully.');
            this.load();

            if (shouldReturnToView && updatedClientId) {
                this.viewLoading.set(true);
                this.showView.set(true);

                this.http.get<any>(`${this.api}/${updatedClientId}`).subscribe({
                    next: (res) => {
                        this.viewingClient.set(res.data);
                        this.viewLoading.set(false);
                    },
                    error: () => {
                        this.viewLoading.set(false);
                    }
                });
            }

            setTimeout(() => this.successMsg.set(''), 3000);
        },
        error: (err: any) => {
            this.saving.set(false);
            this.error.set(err.error?.message || 'Failed to update client.');
        }
        });
    }

    openConfirm(state: ConfirmState) { this.confirmState.set(state); }
 
    closeConfirm() {
        if (this.confirmBusy()) return;
        this.confirmState.set(null);
    }
 
    runConfirm() {
        const state = this.confirmState();
        if (!state) return;
        this.confirmBusy.set(true);
        state.action();
    }

    openRemove(client: Client, event: Event) {
        event.stopPropagation();
        this.openConfirm({
            title: 'Remove client',
            message: `Remove "${client.name}" from your client list?`,
            detail: 'The record is hidden but all linked invoices are kept intact. Contact your administrator to restore it if needed.',
            confirmLabel: 'Remove',
            action: () => {
                this.http.delete<any>(`${this.api}/${client.id}`).subscribe({
                    next: () => {
                        this.confirmBusy.set(false);
                        this.confirmState.set(null);
                        if (this.viewingClient()?.id === client.id) this.closeView();
                        this.successMsg.set(`${client.name} removed successfully.`);
                        this.load();
                        setTimeout(() => this.successMsg.set(''), 3000);
                    },
                    error: (err: any) => {
                        this.confirmBusy.set(false);
                        this.confirmState.set(null);
                        this.error.set(err.error?.message || 'Failed to remove client.');
                    }
                });
            }
        });
    }

    toggleRemoved() {
        if (!this.isAdmin()) return;           // guard — shouldn't be reachable via UI
        const next = !this.showRemoved();
        this.showRemoved.set(next);
        if (next && this.removedClients().length === 0) this.loadRemoved();
    }
 
    loadRemoved() {
        if (!this.isAdmin()) return;
        this.removedLoading.set(true);
        const qs = this.removedSearch.trim()
            ? `?search=${encodeURIComponent(this.removedSearch.trim())}` : '';
 
        this.http.get<any>(`${this.api}/removed${qs}`).subscribe({
            next: (res) => {
                this.removedClients.set(res.data.clients);
                this.removedLoading.set(false);
            },
            error: () => { this.removedLoading.set(false); }
        });
    }
 
    onRemovedSearchChange(value: string) {
        this.removedSearch = value;
        this.removedSearchSubject.next(value);
    }
 
    openRestore(client: Client) {
        this.openConfirm({
            title: 'Restore client',
            message: `Restore "${client.name}"?`,
            detail: 'They will reappear in the active client list and can be selected in new invoices.',
            confirmLabel: 'Restore',
            action: () => {
                this.http.patch<any>(`${this.api}/${client.id}/restore`, {}).subscribe({
                    next: () => {
                        this.confirmBusy.set(false);
                        this.confirmState.set(null);
                        this.successMsg.set(`${client.name} restored successfully.`);
                        // Remove from removed list instantly (optimistic)
                        this.removedClients.update(list =>
                            list.filter(c => c.id !== client.id)
                        );
                        // Reload active list so restored client reappears
                        this.load();
                        setTimeout(() => this.successMsg.set(''), 3000);
                    },
                    error: (err: any) => {
                        this.confirmBusy.set(false);
                        this.confirmState.set(null);
                        this.error.set(err.error?.message || 'Failed to restore client.');
                    }
                });
            }
        });
    }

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