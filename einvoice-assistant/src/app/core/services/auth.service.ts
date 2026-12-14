import { Injectable, signal, PLATFORM_ID, inject } from "@angular/core";
import { HttpClient } from "@angular/common/http";
import { Router } from "@angular/router";
import { Observable, tap } from "rxjs";
import { isPlatformBrowser } from "@angular/common";

export interface User {
  id: number;
  name: string;
  email: string;
  role: 'super_admin' | 'admin' | 'staff';
  company_id?: number;
  company_name?: string;
}

@Injectable({
  providedIn: "root",
})
export class AuthService {
  private readonly apiUrl = "/api/auth";
  private readonly adminUrl = "/api/admin";

  private readonly platformId = inject(PLATFORM_ID);
  private readonly isBrowser = isPlatformBrowser(this.platformId);
  
  currentUser = signal<User | null>(this.loadUser());

  constructor(
    private http: HttpClient, 
    private router: Router
  ) {}

  createAdminAccount(adminData: {
    name: string;
    email: string;
    password: string;
    confirmPassword: string;
    role: string;
  }): Observable<any> {
    return this.http.post(`${this.apiUrl}/register/admin`, adminData);
  }

  // Checks the user's real is_verified + has_company status from the DB.
  // Called before showing the company registration form so unverified
  // users are caught at the gate rather than on form submit.
  checkUserStatus(userId: number): Observable<any> {
    return this.http.get<any>(`${this.apiUrl}/check-status/${userId}`);
  }

  verifyEmail(userId: number, otp: string): Observable<any> {
    return this.http.post(`${this.apiUrl}/verify-email`, { userId, otp });
  }

  verifyPasswordResetOtp(userId: number, otp: string): Observable<any> {
    return this.http.post(`${this.apiUrl}/verify-reset-otp`, { userId, otp });
  }

  resendOTP(email: string, type: string): Observable<any> {
    return this.http.post(`${this.apiUrl}/resend-otp`, { email, type });
  }

  createCompanyAccount(companyData: {
    userId: number;
    companyName: string;
    tin: string;
    reg_type: string;
    reg_no: string;
    phone: string;
    email: string;
    add_line1: string;
    add_line2?: string;
    add_line3?: string;
    city: string;
    state: string;
    postcode: string;
    country: string;
    msic_code: string;
    business_description: string;
    sst: string;
    sst_registered: boolean;
  }): Observable<any> {
    return this.http.post(`${this.apiUrl}/register/company`, companyData).pipe(
      tap((res: any) => {
        if (res.data?.token && res.data?.user) {
          localStorage.setItem('token', res.data.token);
          localStorage.setItem('user', JSON.stringify(res.data.user));
          this.currentUser.set(res.data.user);
        }
      })
    );
  }

  login(email: string, password: string): Observable<any> {
    return this.http.post(`${this.apiUrl}/login`, { email, password }).pipe(
      tap((response: any) => { 
        if (response.data?.token) {
          this.storeSession(response.data)
        }
      })
    );
  }

  forgotPassword(email: string): Observable<any> {
    return this.http.post(`${this.apiUrl}/forgot-password`, { email });
  }

  resetPassword(data: {
    email: string;
    newPassword: string;
    confirmNewPassword: string;
  }): Observable<any> {
    return this.http.post(`${this.apiUrl}/reset-password`, data);
  }

  /** Signs out. A reason, if given, is shown on the sign-in page. */
  logout(reason?: string) {
    if (this.isBrowser) {
      localStorage.removeItem("token");
      localStorage.removeItem("user");
      localStorage.removeItem("lastActivity");
    }
    this.currentUser.set(null);
    this.router.navigate(['/login'], reason ? { state: { sessionError: reason } } : undefined);
  }

  isLoggedIn(): boolean {
    return this.isBrowser && !!localStorage.getItem("token");
  }

  getToken(): string | null {
    return this.isBrowser ? localStorage.getItem("token") : null;
  }

  getCompanyUsers(search = ''): Observable<any> {
    const params = search ? `?search=${encodeURIComponent(search)}` : '';
    return this.http.get<any>(`${this.adminUrl}/users${params}`);
  }

  inviteStaff(data: {
    name: string; 
    email: string; 
    role: string;
    department?: string; 
    personalMessage?: string;
    can_upload: boolean; 
    can_view_history: boolean; 
    can_export: boolean;
    can_invite_users: boolean; 
    can_manage_users: boolean;
    can_manage_companies: boolean;
    can_approve_invoices: boolean;
  }): Observable<any> {
    return this.http.post(`${this.adminUrl}/invite`, data);
  }

  validateInviteToken(token: string): Observable<any> {
    return this.http.get(`${this.adminUrl}/invite/validate`, { params: { token } });
  }

  acceptInvite(data: { token: string; password: string; confirmPassword: string }): Observable<any> {
    return this.http.post(`${this.adminUrl}/invite/accept`, data).pipe(
      tap((res: any) => { if (res.data?.token) this.storeSession(res.data); })
    );
  }

  resendInvite(id: number): Observable<any> {
    return this.http.post(`${this.adminUrl}/invite/${id}/resend`, {});
  }
 
  revokeInvite(id: number): Observable<any> {
    return this.http.delete(`${this.adminUrl}/invite/${id}`);
  }
 
  /**
   * Owner only: hand the company to another admin. On success this user is an
   * admin from now on, so the stored profile is updated to match.
   */
  transferOwnership(userId: number, password: string): Observable<any> {
    return this.http.post(`${this.adminUrl}/transfer-ownership`, { userId, password }).pipe(
      tap(() => {
        const me = this.currentUser();
        if (!me) return;
        const updated = { ...me, role: 'admin' };
        if (this.isBrowser) localStorage.setItem('user', JSON.stringify(updated));
        this.currentUser.set(updated as any);
      }),
    );
  }

  deactivateUser(id: number): Observable<any> {
    return this.http.patch(`${this.adminUrl}/users/${id}/deactivate`, {});
  }
 
  activateUser(id: number): Observable<any> {
    return this.http.patch(`${this.adminUrl}/users/${id}/activate`, {});
  }

  updateUser(id: number, data: {
    role?: string;
    can_upload?: boolean; can_view_history?: boolean; can_export?: boolean;
    can_invite_users?: boolean; can_manage_users?: boolean;
    can_manage_companies?: boolean; can_approve_invoices?: boolean;
  }): Observable<any> {
    return this.http.patch(`${this.adminUrl}/users/${id}`, data);
  }
 
  removeUser(id: number): Observable<any> {
    return this.http.delete(`${this.adminUrl}/users/${id}`);
  }
  
  private storeSession(response: any) {
    if (!this.isBrowser) return;
 
    // ── Normalise the response shape ───────────────────────────────
    // Handle both shapes:
    //   login: { token, id, name, email, role, company_id, ... }
    //   acceptInvite: { token, user: { id, name, email, role, ... } }
    const token = response.token;
    if (!token) return;
 
    // If the user fields are nested under a 'user' key, unwrap them
    const user: any = response.user
        ? { ...response.user } // acceptInvite shape
        : (({ token: _t, ...rest }) => rest)(response);  // login shape
 
    localStorage.setItem('token', token);
    localStorage.setItem('user', JSON.stringify(user));
    this.currentUser.set(user);
  }

  private loadUser(): User | null {
    if (!this.isBrowser) return null;
    try {
      const userData = localStorage.getItem("user");
      return userData ? JSON.parse(userData) : null;
    } catch (error) {
      console.error("Error loading user from localStorage", error);
      return null;
    }
  }
}