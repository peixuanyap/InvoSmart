import { Component, OnInit, signal, computed } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ReactiveFormsModule, FormBuilder, Validators } from '@angular/forms';
import { RouterModule } from '@angular/router';
import { AuthService } from '../../core/services/auth.service';

type Role = 'admin' | 'staff';

@Component({
  selector: 'app-user-management',
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule, RouterModule],
  templateUrl: './user-management.component.html',
  styleUrls: ['./user-management.component.css'],
})
export class UserManagementComponent implements OnInit {
    loading = signal(true);
    saving = signal(false);
    showModal = signal(false);
    showEdit   = signal(false);
    successMsg = signal('');
    errorMsg = signal('');

    users = signal<any[]>([]);
    invitations = signal<any[]>([]);
    stats = signal({ totalUsers: 0, admins: 0, staffOfficers: 0, pendingInvites: 0 });
    editingUser = signal<any>(null);

    currentUser = computed(() => this.auth.currentUser());
    isSuperAdmin = computed(() => this.currentUser()?.role === 'super_admin');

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

    constructor(private auth: AuthService, private fb: FormBuilder) {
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
        this.auth.getCompanyUsers().subscribe({
            next: (res: any) => {
                this.users.set(res.data.users);
                this.invitations.set(res.data.invitations);
                this.stats.set(res.data.stats);
                this.loading.set(false);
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

    deactivate(user: any) {
        if (!confirm(`Deactivate ${user.name}?`)) 
            return;

        this.auth.deactivateUser(user.id).subscribe({
            next: () => { this.successMsg.set('User deactivated.'); this.loadUsers(); setTimeout(() => this.successMsg.set(''), 3000); },
            error: (err: any) => this.errorMsg.set(err.error?.message || 'Failed.')
        });
    }

    activate(user: any) {
        this.auth.activateUser(user.id).subscribe({
            next: () => { this.successMsg.set('User reactivated.'); this.loadUsers(); setTimeout(() => this.successMsg.set(''), 3000); },
            error: (err: any) => this.errorMsg.set(err.error?.message || 'Failed.')
        });
    }
    
    resendInvite(inv: any) {
        this.auth.resendInvite(inv.id).subscribe({
            next: () => { this.successMsg.set('Invitation resent.'); setTimeout(() => this.successMsg.set(''), 3000); },
            error: (err: any) => this.errorMsg.set(err.error?.message || 'Failed to resend.')
        });
    }
    
    revokeInvite(inv: any) {
        if (!confirm(`Revoke invitation for ${inv.name}?`)) 
            return;

        this.auth.revokeInvite(inv.id).subscribe({
            next: () => { this.successMsg.set('Invitation revoked.'); this.loadUsers(); setTimeout(() => this.successMsg.set(''), 3000); },
            error: (err: any) => this.errorMsg.set(err.error?.message || 'Failed.')
        });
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