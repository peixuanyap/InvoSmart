import { Component, OnInit, signal, computed, inject } from '@angular/core';
import { debounceTime, distinctUntilChanged, Subject } from 'rxjs';
import { CommonModule } from '@angular/common';
import { ReactiveFormsModule, FormsModule, FormBuilder, Validators } from '@angular/forms';
import { RouterModule } from '@angular/router';
import { AuthService } from '../../core/services/auth.service';
import { PermissionsService } from '../../core/services/permissions.service';
import { TourService } from '../../core/tour/tour.service';

type Role = 'admin' | 'staff';

// ── Confirmation modal state ──────────────────────────────────────
interface ConfirmState {
  title:   string;
  message: string;
  detail?: string;
  icon:    string;
  variant: 'danger' | 'warning';
  confirmLabel: string;
  action: () => void;
}

@Component({
  selector: 'app-user-management',
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule, FormsModule, RouterModule],
  templateUrl: './user-management.component.html',
  styleUrls: ['./user-management.component.css'],
})
export class UserManagementComponent implements OnInit {
    loading = signal(true);
    saving = signal(false);
    showModal = signal(false);
    showEdit = signal(false);
    successMsg = signal('');
    errorMsg = signal('');

    users = signal<any[]>([]);
    invitations = signal<any[]>([]);
    stats = signal({ totalUsers: 0, admins: 0, staffOfficers: 0, pendingInvites: 0 });
    editingUser = signal<any>(null);

    searchQuery  = '';
    roleFilter = signal('');
    statusFilter = signal('');
    typeFilter = signal('');

    private searchSubject = new Subject<string>();
 
    activeFilters = signal<{ label: string; key: string }[]>([]);
    
    // Unified computed list — users + pending invitations, all filters applied.
    filteredRows = computed(() => {
        const q = this.searchQuery.trim().toLowerCase();
    
        const userRows: any[] = this.users().map(u => ({ ...u, _kind: 'user' }));
        const invRows: any[]  = this.invitations()
        .filter(i => i.status === 'pending')
        .map(i => ({ ...i, _kind: 'invitation' }));
    
        let rows = [...userRows, ...invRows];
    
        // Local text filter — backend also filters on load, this covers
        // instant feedback while the debounce is in flight.
        if (q) {
        rows = rows.filter(r =>
            (r.name  || '').toLowerCase().includes(q) ||
            (r.email || '').toLowerCase().includes(q)
        );
        }
    
        // Role filter — signal read tracked by computed()
        const role = this.roleFilter();
        if (role) {
        rows = rows.filter(r => r.role === role);
        }
    
        // Status filter — context-aware for users vs invitations
        const status = this.statusFilter();

        if (status) {
        rows = rows.filter(r => {

            // ── USER STATUS ─────────────────────
            if (r._kind === 'user') {
            if (status === 'active') {
                return r.is_active === true;
            }

            if (status === 'inactive') {
                return r.is_active === false;
            }

            // user should NOT appear for invitation statuses
            return false;
            }

            // ── INVITATION STATUS ───────────────
            if (r._kind === 'invitation') {
            if (status === 'pending') {
                return !this.isExpired(r);
            }

            if (status === 'expired') {
                return this.isExpired(r);
            }

            // invitation should NOT appear for user statuses
            return false;
            }

            return false;
        });
        }
    
        // Type filter
        const type = this.typeFilter();
        if (type === 'users')
            rows = rows.filter(r => r._kind === 'user');
        if (type === 'invitations')
            rows = rows.filter(r => r._kind === 'invitation');
    
        return rows;

    });

    visibleTotal = computed(() => {
        const activeInvitations = this.invitations()
        .filter(i => i.status === 'pending');
        return this.users().length + activeInvitations.length;
    });

    confirmState  = signal<ConfirmState | null>(null);
    confirmBusy   = signal(false);

    private auth  = inject(AuthService);
    private perms = inject(PermissionsService);
    private readonly tour = inject(TourService);   // first-visit tips

    currentUser = computed(() => this.auth.currentUser());
    isSuperAdmin = computed(() => this.currentUser()?.role === 'super_admin');
    isAdmin = computed(() => this.currentUser()?.role === 'admin');

    canManageUsers = computed(() => this.isSuperAdmin() || this.isAdmin() || this.perms.canManageUsers());
    canInviteUsers = computed(() => this.isSuperAdmin() || this.isAdmin() || this.perms.canInviteUsers());

    // ── Transfer ownership (owner only) ──────────────────────────────────
    showTransfer = signal(false);
    transferBusy = signal(false);
    transferError = signal('');
    transferTo: number | null = null;
    transferPassword = '';
    transferUnderstood = false;

    /** Active admins of this company: the only people ownership can go to. */
    transferCandidates = computed(() =>
        this.users().filter((u: any) => u.role === 'admin' && u.is_active && !this.isCurrentUser(u)));

    openTransfer() {
        this.transferTo = this.transferCandidates().length === 1 ? this.transferCandidates()[0].id : null;
        this.transferPassword = '';
        this.transferUnderstood = false;
        this.transferError.set('');
        this.showTransfer.set(true);
    }

    closeTransfer() {
        if (this.transferBusy()) return;
        this.transferPassword = '';
        this.showTransfer.set(false);
    }

    confirmTransfer() {
        if (this.transferBusy()) return;
        if (!this.transferTo) { this.transferError.set('Choose the admin who will become the owner.'); return; }
        if (!this.transferPassword) { this.transferError.set('Enter your password to confirm.'); return; }
        if (!this.transferUnderstood) { this.transferError.set('Tick the box to confirm you understand.'); return; }
        this.transferBusy.set(true);
        this.transferError.set('');
        this.auth.transferOwnership(Number(this.transferTo), this.transferPassword).subscribe({
            next: (res: any) => {
                this.transferBusy.set(false);
                this.transferPassword = '';
                this.showTransfer.set(false);
                this.perms.loadFromRole('admin');
                this.successMsg.set(res?.message || 'Ownership transferred.');
                this.loadUsers();
                setTimeout(() => this.successMsg.set(''), 6000);
            },
            error: (err: any) => {
                this.transferBusy.set(false);
                this.transferError.set(err?.error?.message || 'Ownership could not be transferred.');
            },
        });
    }

    /**
     * Same rule as the backend: nobody changes the company owner, only the
     * owner changes an admin, and nobody changes their own row here.
     */
    canManage(row: { role: string }): boolean {
        if (!this.canManageUsers() || row.role === 'super_admin' || this.isCurrentUser(row as any)) return false;
        return row.role !== 'admin' || this.isSuperAdmin();
    }

    inviteForm: any;
    editForm: any;

    private staffPerms = {
        can_upload: true,
        can_view_history: true,
        can_export: true,
        can_invite_users: false,
        can_manage_users: false,
        can_manage_companies: false,
        can_approve_invoices: false
    };
    private adminPerms ={
        can_upload: true,
        can_view_history: true,
        can_export: true,
        can_invite_users: true,
        can_manage_users: true,
        can_manage_companies: true,
        can_approve_invoices: true
    };

    constructor(private fb: FormBuilder) {
        this.inviteForm = this.fb.group({
            name: ['', [Validators.required, Validators.minLength(2)]],
            email: ['', [Validators.required, Validators.email]],
            role: ['staff', Validators.required],
            department: [''],
            personalMessage: [''],
            can_upload: [true],
            can_view_history: [true],
            can_export: [true],
            can_invite_users: [false],
            can_manage_users: [false],
            can_manage_companies: [false],
            can_approve_invoices: [false],
        });

        this.editForm = this.fb.group({
            role: ['staff', Validators.required],
            department: [''],
            can_upload: [false],
            can_view_history: [false],
            can_export: [false],
            can_invite_users: [false],
            can_manage_users: [false],
            can_manage_companies: [false],
            can_approve_invoices: [false],
        });
    }

    ngOnInit() {
        this.loadUsers();

        this.searchSubject.pipe(
            debounceTime(350),
            distinctUntilChanged(),
        ).subscribe(() => this.loadUsers());

    
        // When role changes, update default permissions
        this.inviteForm.get('role')?.valueChanges.subscribe((role: Role) => {
            const perms = role === 'admin' ? this.adminPerms : this.staffPerms;
            this.inviteForm.patchValue(perms, { emitEvent: false });
        });

        this.editForm.get('role')?.valueChanges.subscribe((role: Role) => {
            const perms = role === 'admin' ? this.adminPerms : this.staffPerms;
            this.editForm.patchValue(perms, { emitEvent: false });
        });
    }
    
    loadUsers() {
        this.loading.set(true);
        this.auth.getCompanyUsers(this.searchQuery.trim()).subscribe({
            next: (res: any) => {
                this.users.set(res.data.users);
                this.invitations.set(res.data.invitations);
                this.stats.set(res.data.stats);
                this.loading.set(false);
                this.tour.offer('user-management');
            },
            error: () => { this.loading.set(false); this.errorMsg.set('Failed to load users.'); }
        });
    }

    openModal() {
        this.inviteForm.reset({ role: 'staff', ...this.staffPerms });
        this.errorMsg.set('');
        this.showModal.set(true);
    }

    closeModal() { 
        this.showModal.set(false); this.errorMsg.set(''); 
    }

    togglePerm(name: string) {
        if (this.inviteForm.get('role')?.value === 'admin') return;

        const control = this.f(name);
        control?.setValue(!control.value);
    }

    submitInvite() {
        this.inviteForm.markAllAsTouched();
        if (this.inviteForm.invalid) return;
    
        this.saving.set(true);
        this.errorMsg.set('');
    
        this.auth.inviteStaff(this.inviteForm.value as any).subscribe({
            next: (res: any) => {
                this.saving.set(false);
                this.showModal.set(false);
                this.successMsg.set(res.message || 'Invitation sent successfully.');
                this.loadUsers();
                setTimeout(() => this.successMsg.set(''), 4000);
            },
            error: (err: any) => {
                console.log('INVITE ERROR:', err.status, err.error);
                this.saving.set(false);
                this.errorMsg.set(err.error?.message || err.error?.error || 'Failed to send invitation.');
            }
        });
    }

    openEdit(user: any) {
        this.editingUser.set(user);
        this.errorMsg.set('');
    
        // Pre-fill form with current user values
        this.editForm.patchValue({
            role: user.role,
            department: user.department || '',
            can_upload: user.can_upload ?? true,
            can_view_history: user.can_view_history ?? true,
            can_export: user.can_export ?? true,
            can_invite_users: user.can_invite_users ?? false,
            can_manage_users: user.can_manage_users ?? false,
            can_manage_companies: user.can_manage_companies ?? false,
            can_approve_invoices: user.can_approve_invoices ?? false,
        }, { emitEvent: false });  // emitEvent: false prevents role change triggering permission reset
    
        this.showEdit.set(true);
    }
    
    closeEdit() { 
        this.showEdit.set(false); 
        this.editingUser.set(null); 
        this.errorMsg.set(''); 
    }
    
    submitEdit() {
        this.editForm.markAllAsTouched();
        if (this.editForm.invalid) return;
 
        this.saving.set(true);
        this.errorMsg.set('');
 
        this.auth.updateUser(this.editingUser()?.id, this.editForm.value).subscribe({
            next: () => {
                this.saving.set(false);
                this.showEdit.set(false);
                this.editingUser.set(null);
                this.successMsg.set('User updated successfully.');
                this.loadUsers();
                setTimeout(() => this.successMsg.set(''), 3000);
            },
            error: (err: any) => {
                this.saving.set(false);
                this.errorMsg.set(err.error?.message || 'Failed to update user.');
            }
        });
    }

    // ── Confirmation modal helpers ────────────────────────────────
    openConfirm(state: ConfirmState) {
        this.confirmState.set(state);
    }
    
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

    deactivate(user: any) {
        this.openConfirm({
            title: 'Deactivate user',
            message: `Are you sure you want to deactivate ${user.name}?`,
            detail: 'They will lose access immediately and cannot log in until reactivated.',
            icon: 'person_off',
            variant: 'danger',
            confirmLabel: 'Deactivate',
            action: () => {
                this.auth.deactivateUser(user.id).subscribe({
                next: () => {
                    this.confirmBusy.set(false);
                    this.confirmState.set(null);
                    this.successMsg.set('User deactivated.');
                    this.loadUsers();
                    setTimeout(() => this.successMsg.set(''), 3000);
                },
                error: (err: any) => {
                    this.confirmBusy.set(false);
                    this.confirmState.set(null);
                    this.errorMsg.set(err.error?.message || 'Failed to deactivate user.');
                }
                });
            }
        });
    }
    
    // ── Activate — opens confirm modal ───────────────────────────
    activate(user: any) {
        this.openConfirm({
        title: 'Reactivate user',
        message: `Reactivate ${user.name}?`,
        detail: 'They will regain access to the system with their previous permissions.',
        icon: 'person',
        variant: 'warning',
        confirmLabel: 'Reactivate',
        action: () => {
            this.auth.activateUser(user.id).subscribe({
            next: () => {
                this.confirmBusy.set(false);
                this.confirmState.set(null);
                this.successMsg.set('User reactivated.');
                this.loadUsers();
                setTimeout(() => this.successMsg.set(''), 3000);
            },
            error: (err: any) => {
                this.confirmBusy.set(false);
                this.confirmState.set(null);
                this.errorMsg.set(err.error?.message || 'Failed to reactivate user.');
            }
            });
        }
        });
    }
    
    // ── Revoke invite — opens confirm modal ──────────────────────
    revokeInvite(inv: any) {
        this.openConfirm({
        title: 'Revoke invitation',
        message: `Revoke the invitation for ${inv.name}?`,
        detail: 'The invitation link will be invalidated and they will not be able to join.',
        icon: 'unsubscribe',
        variant: 'danger',
        confirmLabel: 'Revoke',
        action: () => {
            this.auth.revokeInvite(inv.id).subscribe({
            next: () => {
                this.confirmBusy.set(false);
                this.confirmState.set(null);
                this.successMsg.set('Invitation revoked.');
                this.loadUsers();
                setTimeout(() => this.successMsg.set(''), 3000);
            },
            error: (err: any) => {
                this.confirmBusy.set(false);
                this.confirmState.set(null);
                this.errorMsg.set(err.error?.message || 'Failed to revoke invitation.');
            }
            });
        }
        });
    }

    resendInvite(inv: any) {
        this.auth.resendInvite(inv.id).subscribe({
            next: () => { this.successMsg.set('Invitation resent.'); setTimeout(() => this.successMsg.set(''), 3000); },
            error: (err: any) => this.errorMsg.set(err.error?.message || 'Failed to resend.')
        });
    }

    // ── Filter helpers ────────────────────────────────────────────
 
    // Called by the search input (input) event — pushes into the debounced Subject.
    onSearchChange(value: string) {
        this.searchQuery = value;
        this.syncChips();
        this.searchSubject.next(value);   // triggers loadUsers() after 350ms idle
    }
    
    // Dropdown filters apply instantly — just update the signal, computed() reacts.
    onDropdownChange() {
        this.syncChips();
    }
    
    syncChips() {
        const chips: { label: string; key: string }[] = [];
        if (this.searchQuery)        chips.push({ label: `"${this.searchQuery}"`, key: 'search' });
        if (this.roleFilter())       chips.push({ label: this.roleLabel(this.roleFilter()), key: 'role' });
        if (this.statusFilter())     chips.push({ label: this.statusFilter().charAt(0).toUpperCase() + this.statusFilter().slice(1), key: 'status' });
        if (this.typeFilter())       chips.push({ label: this.typeFilter() === 'users' ? 'Users only' : 'Invitations only', key: 'type' });
        this.activeFilters.set(chips);
    }
    
    removeFilter(key: string) {
        if (key === 'search') { this.searchQuery = ''; this.loadUsers(); }
        if (key === 'role')   this.roleFilter.set('');
        if (key === 'status') this.statusFilter.set('');
        if (key === 'type')   this.typeFilter.set('');
        this.syncChips();
    }
    
    clearFilters() {
        this.searchQuery = '';
        this.roleFilter.set('');
        this.statusFilter.set('');
        this.typeFilter.set('');
        this.activeFilters.set([]);
        this.loadUsers();
    }

    isCurrentUser(user: any): boolean {
        return user.id === this.currentUser()?.id;
    }

    initials(name: string): string {
        return (name || '?').split(' ').map(n => n[0]).slice(0, 2).join('').toUpperCase();
    }
    
    avatarColor(role: string): string {
        return { super_admin: 'avatar-purple', admin: 'avatar-indigo', staff: 'avatar-blue' }[role] ?? 'avatar-gray';
    }
    
    roleBadge(role: string): string {
        return { super_admin: 'badge-super', admin: 'badge-admin', staff: 'badge-staff' }[role] ?? '';
    }
    
    roleLabel(role: string): string {
        return { super_admin: 'Super Admin', admin: 'Admin', staff: 'Staff Officer' }[role] ?? role;
    }
    
    isExpired(inv: any): boolean {
        return new Date(inv.expires_at) < new Date();
    }
    
    formatDate(d: string): string {
        if (!d) return 'Never';
        return new Date(d).toLocaleDateString('en-MY', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    }
    
    f(name: string) { 
        return this.inviteForm.get(name); 
    }

    ef(n: string) { 
        return this.editForm.get(n); 
    }

    inv(name: string) { 
        const c = this.f(name); 
        return c?.invalid && c?.touched; 
    }
}