import { Component, computed, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router, RouterModule, NavigationEnd, RouterOutlet } from '@angular/router';
import { filter } from 'rxjs';
import { AuthService } from './core/services/auth.service';

// Page that show full shell (sidebar + topbar)
const SHELL_ROUTES = ['/dashboard', '/admin', '/user-management', '/invoices', '/profile', '/clients'];

// No sidebar
const AUTH_ROUTES  = ['/login', '/register', '/verify-email', '/forgot-password', '/reset-password', '/accept-invite', '/register/company'];
 
@Component({
  selector: 'app-root',
  standalone: true,
  imports: [CommonModule, RouterModule, RouterOutlet],
  templateUrl: './app.html',
  styleUrl: './app.css'
})
export class App {
  currentRoute = signal('');
  sidebarCollapsed = signal(false);

  showShell = computed(() => {
    const route = this.currentRoute();
    const loggedIn = this.auth.isLoggedIn();
    return loggedIn && SHELL_ROUTES.some(r => route.startsWith(r));
  });
 
  currentUser = computed(() => this.auth.currentUser());
 
  initials = computed(() => {
    const name = this.currentUser()?.name ?? '';
    return name.split(' ').map(n => n[0]).slice(0, 2).join('').toUpperCase() || '?';
  });
 
  constructor(private auth: AuthService, private router: Router) {
    this.router.events
      .pipe(filter(e => e instanceof NavigationEnd))
      .subscribe((e: any) => this.currentRoute.set(e.urlAfterRedirects));
  }
 
  isActive(path: string): boolean {
    return this.currentRoute().startsWith(path);
  }
 
  navigate(path: string) { this.router.navigate([path]); }
 
  logout() { this.auth.logout(); }
 
  toggleSidebar() { this.sidebarCollapsed.update(v => !v); }
}
