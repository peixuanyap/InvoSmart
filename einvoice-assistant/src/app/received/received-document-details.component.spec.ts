import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { vi } from 'vitest';
import { ReceivedDocumentDetailsComponent } from './received-document-details.component';
import { ReceivedDocumentFull, ReceivedDocumentsService } from '../core/services/received-documents.service';

const doc = (over: Partial<ReceivedDocumentFull> = {}): ReceivedDocumentFull => ({
  id: 1, uuid: 'U1', long_id: 'L1', internal_id: 'INV-1', type_name: 'Invoice', supplier_name: 'Supplier Sdn Bhd',
  supplier_tin: 'C1', total: 106, issued_at: null, validated_at: '2026-12-02T13:39:00Z', status: 'Valid',
  reject_requested_at: null, reject_reason: null, reject_closes_at: new Date(Date.now() + 10 * 36e5).toISOString(),
  can_reject: true, format: 'json', details: null, validation_link: 'https://preprod.myinvois.hasil.gov.my/U1/share/L1',
  raw_fetched_at: null, ...over,
});

const setup = (svc: Partial<ReceivedDocumentsService>) => {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [ReceivedDocumentDetailsComponent],
    providers: [
      provideRouter([]),
      { provide: ActivatedRoute, useValue: { snapshot: { paramMap: new Map([['uuid', 'U1']]) } } },
      { provide: ReceivedDocumentsService, useValue: svc },
    ],
  });
  const c = TestBed.createComponent(ReceivedDocumentDetailsComponent).componentInstance;
  c.ngOnInit();
  return c;
};

describe('ReceivedDocumentDetailsComponent', () => {
  it('loads the document by the uuid in the address', () => {
    const get = vi.fn(() => of({ statusCode: 200, message: '', data: doc() }));
    const c = setup({ get } as any);
    expect(get).toHaveBeenCalledWith('U1');
    expect(c.doc()?.internal_id).toBe('INV-1');
    expect(c.hoursLeft()).toBe(10);
  });

  it('sends the rejection with its reason and shows the new state', () => {
    const reject = vi.fn(() => of({ statusCode: 200, message: 'Rejection requested.', data: doc({ can_reject: false, reject_requested_at: '2026-12-03T03:00:00Z', reject_reason: 'Wrong qty' }) }));
    const c = setup({ get: () => of({ statusCode: 200, message: '', data: doc() }), reject } as any);
    c.reason = '  Wrong qty ';
    c.confirmReject();
    expect(reject).toHaveBeenCalledWith('U1', 'Wrong qty');
    expect(c.doc()?.reject_requested_at).toBeTruthy();
    expect(c.notice()?.text).toBe('Rejection requested.');
  });

  it('explains when the document is not in the Received list', () => {
    const c = setup({ get: () => throwError(() => ({ status: 404, error: { message: 'Document not found' } })) } as any);
    expect(c.error()).toMatch(/Refresh from MyInvois/);
  });
});
