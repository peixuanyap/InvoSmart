import { Routes } from '@angular/router';
import { authGuard } from './core/guards/auth.guard';
import { permission, permissionAll, permissionAny } from './core/guards/permission.guard';
import { AdjustmentCreateComponent } from './invoice/adjustment-create/adjustment-create.component';
import { AdjustmentDetailsComponent } from './invoice/adjustment-details/adjustment-details.component';

export const routes: Routes = [
    // Public — no login needed
    { path: '', redirectTo: '/landing', pathMatch: 'full' },

    { path: 'landing',    loadComponent: () => import('./landing/landing.component').then(m => m.LandingComponent) },

    { path: 'login', loadComponent: () => import('./auth/login/login.component').then(m => m.LoginComponent) },
    { path: 'register',  loadComponent: () => import('./auth/register/register.component').then(m => m.RegisterComponent) },
    { path: 'verify-email', loadComponent: () => import('./auth/verify-email/verify-email.component').then(m => m.VerifyEmailComponent) },
    { path: 'forgot-password', loadComponent: () => import('./auth/forgot-password/forgot-password.component').then(m => m.ForgotPasswordComponent) },
    { path: 'reset-password', loadComponent: () => import('./auth/reset-password/reset-password.component').then(m => m.ResetPasswordComponent) },
    // Opened on a phone from the QR code on Create Invoice; the link itself is the permission.
    { path: 'capture/:token', loadComponent: () => import('./capture/phone-capture.component').then(m => m.PhoneCaptureComponent) },
    { path: 'accept-invite', loadComponent: () => import('./auth/accept-invite/accept-invite.component').then(m => m.AcceptInviteComponent) },

    // Private — login needed
    { path: 'dashboard', canActivate: [authGuard], loadComponent: () => import('./dashboard/dashboard.component').then(m => m.DashboardComponent) },

    { path: 'my-invoices', canActivate: [authGuard], loadComponent: () => import('./invoice/my-invoices/my-invoices.component').then(m => m.MyInvoicesComponent), data: { myInvoices: true } },

    { path: 'invoices',  canActivate: [authGuard, permission('can_view_history')], loadComponent: () => import('./invoice/invoice.component').then(m => m.InvoicesComponent) },
    { path: 'invoices/new', canActivate: [authGuard, permission('can_upload')], loadComponent: () => import('./invoice/invoice-create/invoice-create.component').then(m => m.InvoiceCreateComponent) },
    { path: 'invoices/:id/edit', canActivate: [authGuard, permission('can_upload')], loadComponent: () => import('./invoice/invoice-create/invoice-create.component').then(m => m.InvoiceCreateComponent) },
    { path: 'invoices/:id', canActivate: [authGuard, permissionAny(['can_view_history', 'can_upload'])], loadComponent: () => import('./invoice/invoice-details/invoice-details.component').then(m => m.InvoiceDetailsComponent) },
    
    { path: 'credit-notes', canActivate: [authGuard, permission('can_view_history')], loadComponent: () => import('./invoice/credit-notes.component').then(m => m.CreditNotesComponent) },
    { path: 'debit-notes', canActivate: [authGuard, permission('can_view_history')], loadComponent: () => import('./invoice/debit-notes.component').then(m => m.DebitNotesComponent) },
    { path: 'refunds', canActivate: [authGuard, permission('can_view_history')], loadComponent: () => import('./invoice/refunds.component').then(m => m.RefundsComponent) },

    { path: 'credit-notes/new', component: AdjustmentCreateComponent, data: { adjType: 'credit_note' }, canActivate: [authGuard, permission('can_upload')] },
    { path: 'debit-notes/new', component: AdjustmentCreateComponent, data: { adjType: 'debit_note' }, canActivate: [authGuard, permission('can_upload')]},
    { path: 'refunds/new', component: AdjustmentCreateComponent, data: { adjType: 'refund' }, canActivate: [authGuard, permission('can_upload')] },

    { path: 'credit-notes/:id/edit', component: AdjustmentCreateComponent, data: { adjType: 'credit_note', editMode: true }, canActivate: [authGuard, permission('can_upload')] },
    { path: 'debit-notes/:id/edit', component: AdjustmentCreateComponent, data: { adjType: 'debit_note', editMode: true }, canActivate: [authGuard, permission('can_upload')] },
    { path: 'refunds/:id/edit', component: AdjustmentCreateComponent, data: { adjType: 'refund', editMode: true }, canActivate: [authGuard, permission('can_upload')] },

    { path: 'credit-notes/:id', component: AdjustmentDetailsComponent, data: { adjType: 'credit_note' }, canActivate: [authGuard, permissionAny(['can_view_history', 'can_upload'])] },
    { path: 'debit-notes/:id', component: AdjustmentDetailsComponent, data: { adjType: 'debit_note' }, canActivate: [authGuard, permissionAny(['can_view_history', 'can_upload'])] },
    { path: 'refunds/:id', component: AdjustmentDetailsComponent, data: { adjType: 'refund' }, canActivate: [authGuard, permissionAny(['can_view_history', 'can_upload'])] },

    { path: 'clients', canActivate: [authGuard, permission('can_view_history')], loadComponent: () => import('./clients/clients.component').then(m => m.ClientsComponent) },
    { path: 'clients/add',canActivate: [authGuard, permission('can_upload')], loadComponent: () => import('./clients/add-client.component').then(m => m.AddClientComponent) },
    { path: 'clients/:id/edit', canActivate: [authGuard, permission('can_upload')], loadComponent: () => import('./clients/add-client.component').then(m => m.AddClientComponent) },

    { path: 'consolidated', canActivate: [authGuard, permission('can_view_history')], loadComponent: () => import('./consolidated/consolidated-list.component').then(m => m.ConsolidatedListComponent) },
    { path: 'consolidated/:id', canActivate: [authGuard, permission('can_view_history')], loadComponent: () => import('./consolidated/consolidated-batch.component').then(m => m.ConsolidatedBatchComponent) },

    { path: 'received', canActivate: [authGuard, permission('can_view_history')], loadComponent: () => import('./received/received-documents.component').then(m => m.ReceivedDocumentsComponent) },
    { path: 'received/:uuid', canActivate: [authGuard, permission('can_view_history')], loadComponent: () => import('./received/received-document-details.component').then(m => m.ReceivedDocumentDetailsComponent) },

    { path: 'profile', canActivate: [authGuard], loadComponent: () => import('./profile/profile.component').then(m => m.ProfileComponent) },

    // Admin — login + admin role needed
    { path: 'pending-approvals', canActivate: [authGuard, permission('can_approve_invoices')], loadComponent: () => import('./admin/pending-approval/pending-approval.component').then(m => m.PendingApprovalComponent) },
    { path: 'user-management', canActivate: [authGuard, permissionAny(['can_invite_users', 'can_manage_users'])], loadComponent: () => import('./admin/user-management/user-management.component').then(m => m.UserManagementComponent) },

    // Fallback
    { path: '**', redirectTo: '/landing' }
];
