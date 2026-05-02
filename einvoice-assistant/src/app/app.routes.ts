import { Routes } from '@angular/router';
import { authGuard } from './core/guards/auth.guard';
import { adminGuard } from './core/guards/admin.guard';

export const routes: Routes = [
    // Public — no login needed
    { path: '', redirectTo: '/login', pathMatch: 'full' },
    { path: 'login', loadComponent: () => import('./auth/login/login.component').then(m => m.LoginComponent) },
    { path: 'register',  loadComponent: () => import('./auth/register/register.component').then(m => m.RegisterComponent) },
    { path: 'verify-email', loadComponent: () => import('./auth/verify-email/verify-email.component').then(m => m.VerifyEmailComponent) },
    { path: 'forgot-password', loadComponent: () => import('./auth/forgot-password/forgot-password.component').then(m => m.ForgotPasswordComponent) },
    { path: 'reset-password', loadComponent: () => import('./auth/reset-password/reset-password.component').then(m => m.ResetPasswordComponent) },
    { path: 'accept-invite', loadComponent: () => import('./auth/accept-invite/accept-invite.component').then(m => m.AcceptInviteComponent) },

    // Private — login needed
    { path: 'dashboard', canActivate: [authGuard], loadComponent: () => import('./dashboard/dashboard.component').then(m => m.DashboardComponent) },
    // { path: 'invoices',  canActivate: [authGuard], loadComponent: () => import('./invoice/invoice-list/invoice-list.component').then(m => m.InvoiceListComponent) },
    // { path: 'invoices/new', canActivate: [authGuard], loadComponent: () => import('./invoice/invoice-create/invoice-create.component').then(m => m.InvoiceCreateComponent) },
    // { path: 'invoices/:id', canActivate: [authGuard], loadComponent: () => import('./invoice/invoice-detail/invoice-detail.component').then(m => m.InvoiceDetailComponent) },
    
    // { path: 'credit-notes', canActivate: [authGuard, permission('can_view_history')], loadComponent: () => import('./invoices/credit-notes.component').then(m => m.CreditNotesComponent) },
    // { path: 'debit-notes', canActivate: [authGuard, permission('can_view_history')], loadComponent: () => import('./invoices/debit-notes.component').then(m => m.DebitNotesComponent) },
    // { path: 'refunds', canActivate: [authGuard, permission('can_view_history')], loadComponent: () => import('./invoices/refunds.component').then(m => m.RefundsComponent) },

    // { path: 'clients', canActivate: [authGuard, permission('can_view_history')], loadComponent: () => import('./clients/clients.component').then(m => m.ClientsComponent) },
    // { path: 'clients/add',canActivate: [authGuard, permission('can_upload')], loadComponent: () => import('./clients/add-client.component').then(m => m.AddClientComponent) },
    // { path: 'clients/:id/edit', canActivate: [authGuard, permission('can_upload')], loadComponent: () => import('./clients/add-client.component').then(m => m.AddClientComponent) },

    // { path: 'profile', canActivate: [authGuard], loadComponent: () => import('./profile/profile.component').then(m => m.ProfileComponent) },

    // Admin — login + admin role needed
    // { path: 'admin', canActivate: [adminGuard], loadComponent: () => import('./admin/admin.component').then(m => m.AdminComponent) },
    // { path: 'pending-approvals', canActivate: [authGuard, permission('can_approve_invoices')], loadComponent: () => import('./invoices/document-list.component').then(m => m.DocumentListComponent) },
    { path: 'user-management', canActivate: [adminGuard], loadComponent: () => import('./admin/user-management/user-management.component').then(m => m.UserManagementComponent) },

    // Fallback
    { path: '**', redirectTo: '/login' }
];
