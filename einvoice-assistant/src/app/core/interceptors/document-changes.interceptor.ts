// frontend/src/app/core/interceptors/document-changes.interceptor.ts
// ─────────────────────────────────────────────────────────────────────────────
// Tells the app when a document or a consolidated batch was created, changed,
// sent, approved, rejected or deleted, so the counts in the side menu update
// at once instead of only after moving to another page (UAT issue 5).
// ─────────────────────────────────────────────────────────────────────────────

import { Injectable, inject, signal } from '@angular/core';
import { HttpEvent, HttpHandler, HttpInterceptor, HttpRequest, HttpResponse } from '@angular/common/http';
import { Observable, tap } from 'rxjs';

/** Goes up by one after each successful change; the side menu listens to it. */
@Injectable({ providedIn: 'root' })
export class DocumentChanges {
  readonly version = signal(0);
  bump() { this.version.update((v) => v + 1); }
}

/**
 * Requests that change documents: anything but GET under these paths, except
 * checks and settings that leave every document as it was.
 */
const NOT_A_CHANGE = /\/(validate-field|extract-receipt|lhdn-credentials|lhdn-certificate|precheck\/feedback)(\/|\?|$)/;
export const changesDocuments = (req: HttpRequest<unknown>): boolean =>
  req.method !== 'GET' && /\/api\/(invoices|consolidations)(\/|\?|$)/.test(req.url) && !NOT_A_CHANGE.test(req.url);

@Injectable()
export class DocumentChangesInterceptor implements HttpInterceptor {
  private readonly changes = inject(DocumentChanges);

  intercept(req: HttpRequest<unknown>, next: HttpHandler): Observable<HttpEvent<unknown>> {
    if (!changesDocuments(req)) return next.handle(req);
    return next.handle(req).pipe(
      tap((event) => {
        if (event instanceof HttpResponse && event.ok) this.changes.bump();
      }),
    );
  }
}
