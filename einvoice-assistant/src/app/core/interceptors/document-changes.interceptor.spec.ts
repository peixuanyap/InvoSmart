import { HttpRequest } from '@angular/common/http';
import { changesDocuments } from './document-changes.interceptor';

/** Which requests refresh the side menu's counts. */
describe('changesDocuments', () => {
  const req = (method: string, url: string) => new HttpRequest(method as any, url, null);
  it('counts changes to documents and consolidated batches', () => {
    expect(changesDocuments(req('POST', 'http://x/api/invoices'))).toBe(true);
    expect(changesDocuments(req('PATCH', 'http://x/api/invoices/12/approve'))).toBe(true);
    expect(changesDocuments(req('POST', 'http://x/api/consolidations/3/import'))).toBe(true);
  });
  it('ignores reads and other areas', () => {
    expect(changesDocuments(req('GET', 'http://x/api/invoices?limit=1'))).toBe(false);
    expect(changesDocuments(req('POST', 'http://x/api/clients'))).toBe(false);
    expect(changesDocuments(req('POST', 'http://x/api/invoices/validate-field'))).toBe(false);
    expect(changesDocuments(req('POST', 'http://x/api/invoices/extract-receipt'))).toBe(false);
  });
});
