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

  // Features section: the four core features, one shown at a time
  readonly coreFeatures = [
    { title: 'Read receipts with AI', desc: 'Upload a photo or PDF. Supplier, line items, tax and totals are filled in, each with a confidence score.' },
    { title: 'Checks before submitting', desc: 'TINs are confirmed with LHDN and every field is checked against the MyInvois rules before anything is sent.' },
    { title: 'Approval queue', desc: 'Managers review invoices first. Ones over RM 1,000 or close to LHDN\'s 72-hour limit go to the top.' },
    { title: 'Submit, cancel and adjust', desc: 'Submit in one click, cancel within 72 hours, issue credit, debit or refund notes after that, and download any e-Invoice as PDF, XML or JSON.' },
  ];
  activeFeature = signal(0);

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

  // The page lives at /landing, so a plain href="#features" resolves to "/#features"
  // (base href "/"), reloads the root route and loses the fragment. Scroll in place instead.
  scrollTo(event: Event, id: string) {
    event.preventDefault();
    this.mobileMenuOpen.set(false);
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // Arrow keys move between the feature tabs
  onFeatureKey(e: KeyboardEvent) {
    const n = this.coreFeatures.length;
    const step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = (this.activeFeature() + step + n) % n;
    this.activeFeature.set(next);
    document.getElementById('feat-tab-' + next)?.focus();
  }

  toggleMobileMenu() {
    this.mobileMenuOpen.update(v => !v);
  }
}