import { Component, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router, RouterModule } from '@angular/router';
import { AuthService } from '../core/services/auth.service';

@Component({
  selector: 'app-landing',
  standalone: true,
  imports: [CommonModule, RouterModule],
  templateUrl: './landing.component.html',
  styleUrls: ['./landing.component.css'],
})
export class LandingComponent {
  private router = inject(Router);
  private auth = inject(AuthService);

  currentYear = new Date().getFullYear();
  mobileMenuOpen = signal(false);

  ngOnInit() {
    // If already logged in, skip landing and go to dashboard
    if (this.auth.isLoggedIn()) {
      this.router.navigate(['/dashboard']);
    }
  }

  goLogin() { 
    this.router.navigate(['/login']); 
}

  goRegister() { 
    this.router.navigate(['/register']); 
}

  toggleMobileMenu() {
    this.mobileMenuOpen.update(v => !v);
  }
}