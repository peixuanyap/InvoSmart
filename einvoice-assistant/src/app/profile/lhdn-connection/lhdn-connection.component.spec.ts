import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { vi } from 'vitest';
import { LhdnConnectionComponent } from './lhdn-connection.component';
import { InvoiceService, LhdnConnection } from '../../core/services/invoice.service';

/** The company's own certificate: uploaded by the owner on the MyInvois API tab. */
const connection = (cert: Partial<LhdnConnection['signing']['certificate']> = {}): LhdnConnection => ({
  environment: 'sandbox', source: 'company', canEdit: true, updatedAt: null, updatedBy: null, configured: true,
  clientId: 'abc…', hasSecondSecret: false, tested: true, ok: true, message: '',
  signing: { mode: 'auto', requested: true, documentVersion: cert.configured ? '1.1' : '1.0', certificate: { configured: false, ...cert } },
  sync: { verdictMinutes: 5, documentMinutes: 30, verdictsAt: null, documentsAt: null, lastError: null },
});

const setup = (svc: Partial<InvoiceService>) => {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [LhdnConnectionComponent],
    providers: [{ provide: InvoiceService, useValue: { getLhdnConnection: () => of(connection()), ...svc } }],
  });
  const c = TestBed.createComponent(LhdnConnectionComponent).componentInstance;
  c.ngOnInit();
  return c;
};

describe('LhdnConnectionComponent – signing certificate', () => {
  it('uploads the file as base64 with its password, then forgets the password', async () => {
    const upload = vi.fn(() => of('Certificate saved.'));
    const c = setup({ uploadSigningCertificate: upload } as any);
    c.startCert();
    c.certFile = new File([new Uint8Array([0x30, 0x82, 0x01])], 'company.p12');
    c.certPassword = 'secret';
    await c.uploadCert();
    expect(upload).toHaveBeenCalledWith(btoa(String.fromCharCode(0x30, 0x82, 0x01)), 'secret');
    expect(c.certPassword).toBe('');
    expect(c.certEditing()).toBe(false);
    expect(c.certNotice()).toBe('Certificate saved.');
  });

  it('asks for a file before sending anything', async () => {
    const upload = vi.fn();
    const c = setup({ uploadSigningCertificate: upload } as any);
    c.startCert();
    await c.uploadCert();
    expect(upload).not.toHaveBeenCalled();
    expect(c.certError()).toMatch(/Choose the certificate file/);
  });

  it('shows why the server refused it (e.g. another company’s TIN)', async () => {
    const msg = 'The certificate is for TIN C99999999990, but this company’s TIN is C25845632020. Nothing was saved.';
    const c = setup({ uploadSigningCertificate: () => throwError(() => ({ error: { message: msg } })) } as any);
    c.startCert();
    c.certFile = new File(['x'], 'other.p12');
    await c.uploadCert();
    expect(c.certError()).toBe(msg);
    expect(c.certEditing()).toBe(true);           // still open, to try another file
  });

  it('asks to confirm before removing', () => {
    const remove = vi.fn(() => of('Certificate removed.'));
    const c = setup({ removeSigningCertificate: remove } as any);
    c.removeCert();
    expect(remove).not.toHaveBeenCalled();
    c.removeCert();
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it('explains when LHDN would reject the stored certificate', () => {
    const c = setup({ getLhdnConnection: () => of(connection({ configured: true, valid: true, problems: ['TIN differs'] })) });
    expect(c.signingSummary()).toMatch(/would reject/);
  });
});
