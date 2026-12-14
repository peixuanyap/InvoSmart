import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Router, UrlTree, provideRouter } from '@angular/router';
import { Observable, firstValueFrom, isObservable } from 'rxjs';
import { permission } from './permission.guard';
import { AuthService } from '../services/auth.service';

describe('permission guard', () => {
  let http: HttpTestingController;
  const run = (flag: any) => TestBed.runInInjectionContext(() => permission(flag)({} as any, {} as any));

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]), provideHttpClient(), provideHttpClientTesting(),
        { provide: AuthService, useValue: { isLoggedIn: () => true, currentUser: () => ({ role: 'staff' }) } },
      ],
    });
    http = TestBed.inject(HttpTestingController);
  });

  it('waits for a staff user\'s permissions when the page is opened directly', async () => {
    const result = run('can_upload') as Observable<boolean | UrlTree>;
    expect(isObservable(result)).toBe(true);
    const done = firstValueFrom(result);
    http.expectOne('/api/auth/me').flush({ role: 'staff', can_upload: true, can_view_history: true });
    expect(await done).toBe(true);
  });

  it('still sends them to the dashboard when they lack the permission', async () => {
    const done = firstValueFrom(run('can_approve_invoices') as Observable<boolean | UrlTree>);
    http.expectOne('/api/auth/me').flush({ role: 'staff', can_upload: true, can_approve_invoices: false });
    const r = await done;
    expect(r instanceof UrlTree && TestBed.inject(Router).serializeUrl(r)).toBe('/dashboard');
  });
});
