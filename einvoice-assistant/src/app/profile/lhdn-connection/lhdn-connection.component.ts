// profile/lhdn-connection/lhdn-connection.component.ts
// ─────────────────────────────────────────────────────────────────────────────
// The company's link to LHDN MyInvois: its own Client ID and Secret, whether
// MyInvois accepts them, the signing certificate, and how often statuses are
// refreshed.
//   - Every admin can see the status and test the connection.
//   - Only the company owner (who registered the company) can enter, replace
//     or remove the credentials.
//   - Secrets go to the backend once, are stored encrypted, and never come
//     back: this page shows their state, never their values.
// ─────────────────────────────────────────────────────────────────────────────
import { Component, HostListener, OnInit, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { InvoiceService, LhdnConnection } from '../../core/services/invoice.service';

@Component({
  selector: 'app-lhdn-connection',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './lhdn-connection.component.html',
  styleUrls: ['./lhdn-connection.component.css'],
})
export class LhdnConnectionComponent implements OnInit {
  private readonly invoiceSvc = inject(InvoiceService);

  info = signal<LhdnConnection | null>(null);
  loading = signal(true);
  testing = signal(false);
  failed = signal(false);
  help = signal<'credentials' | 'certificate' | null>(null);

  // Owner's form
  editing = signal(false);
  saving = signal(false);
  confirmRemove = signal(false);
  formError = signal('');
  notice = signal('');
  form = { environment: 'sandbox' as 'sandbox' | 'production', clientId: '', clientSecret1: '', clientSecret2: '' };

  environmentLabel = computed(() => {
    switch (this.info()?.environment) {
      case 'production': return 'Production (live)';
      case 'sandbox': return 'Sandbox (testing)';
      default: return 'Not set up';
    }
  });

  /** One sentence on how the next document will be sent. */
  signingSummary = computed(() => {
    const s = this.info()?.signing;
    if (!s) return '';
    if (s.mode === 'off') return 'Signing is switched off in the server settings (LHDN_SIGN=off). Documents go out unsigned, as version 1.0.';
    if (!s.certificate.configured) return 'No certificate is loaded. Documents go out unsigned, as version 1.0, which LHDN still accepts.';
    if (s.certificate.valid === false) return s.certificate.error || 'The certificate has expired. Documents go out unsigned, as version 1.0, until it is replaced.';
    if (!s.requested) return 'A certificate is loaded but "Digital signature (v1.1)" is off under Invoice Templates. Documents go out unsigned, as version 1.0.';
    return 'Documents are signed with this certificate and sent as version 1.1.';
  });

  ngOnInit() { this.load(false); }

  test() { this.load(true); }

  /** The how-to pop-up (from the ⓘ beside a section title). */
  openHelp(which: 'credentials' | 'certificate') { this.help.set(which); }
  closeHelp() { this.help.set(null); }

  @HostListener('document:keydown.escape')
  onEscape() { if (this.help()) this.closeHelp(); }

  startEdit() {
    const env = this.info()?.environment;
    this.form = { environment: env === 'production' ? 'production' : 'sandbox', clientId: '', clientSecret1: '', clientSecret2: '' };
    this.formError.set('');
    this.notice.set('');
    this.confirmRemove.set(false);
    this.editing.set(true);
  }

  cancelEdit() {
    this.form = { ...this.form, clientId: '', clientSecret1: '', clientSecret2: '' };
    this.editing.set(false);
    this.formError.set('');
  }

  save() {
    if (this.saving()) return;
    const f = this.form;
    if (!f.clientId.trim() || !f.clientSecret1.trim()) {
      this.formError.set('Enter the Client ID and Client Secret 1.');
      return;
    }
    this.saving.set(true);
    this.formError.set('');
    this.invoiceSvc.saveLhdnCredentials({
      environment: f.environment,
      clientId: f.clientId.trim(),
      clientSecret1: f.clientSecret1.trim(),
      clientSecret2: f.clientSecret2.trim() || undefined,
    }).subscribe({
      next: (r) => {
        this.saving.set(false);
        this.cancelEdit(); // also clears the typed secrets from the page
        this.notice.set(r.message);
        this.load(r.verified);
      },
      error: (err) => {
        this.saving.set(false);
        this.formError.set(err?.error?.message || 'The credentials could not be saved.');
      },
    });
  }

  remove() {
    if (!this.confirmRemove()) { this.confirmRemove.set(true); return; }
    this.saving.set(true);
    this.invoiceSvc.removeLhdnCredentials().subscribe({
      next: (message) => { this.saving.set(false); this.confirmRemove.set(false); this.notice.set(message); this.load(false); },
      error: (err) => { this.saving.set(false); this.confirmRemove.set(false); this.formError.set(err?.error?.message || 'The credentials could not be removed.'); },
    });
  }

  private load(test: boolean) {
    (test ? this.testing : this.loading).set(true);
    this.invoiceSvc.getLhdnConnection(test).subscribe({
      next: (d) => { this.info.set(d); this.failed.set(false); this.loading.set(false); this.testing.set(false); },
      error: () => { this.failed.set(true); this.loading.set(false); this.testing.set(false); },
    });
  }
}
