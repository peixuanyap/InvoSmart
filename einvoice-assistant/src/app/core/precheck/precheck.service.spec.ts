import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { PrecheckService } from './precheck.service';

describe('PrecheckService', () => {
  let svc: PrecheckService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    svc = TestBed.inject(PrecheckService);
    http = TestBed.inject(HttpTestingController);
  });

  it('loads the check for a document', () => {
    let got: any;
    svc.check(7).subscribe((r) => (got = r));
    http.expectOne('/api/invoices/7/precheck').flush({ data: { invoiceId: 7, findings: [] } });
    expect(got.invoiceId).toBe(7);
  });

  it('sends what the user did with a finding', () => {
    svc.feedback(7, { id: 'smart:tax-type:0', source: 'rule' } as any, 'applied').subscribe();
    const req = http.expectOne('/api/invoices/7/precheck/feedback');
    expect(req.request.body).toEqual({ findingId: 'smart:tax-type:0', source: 'rule', action: 'applied' });
    req.flush({});
  });

  it('loads the explanations of an LHDN rejection', () => {
    let got: any[] = [];
    svc.lhdnHelp(3).subscribe((r) => (got = r));
    http.expectOne('/api/invoices/3/lhdn-help').flush({ data: { explanations: [{ code: 'ERR406' }] } });
    expect(got[0].code).toBe('ERR406');
  });
});
