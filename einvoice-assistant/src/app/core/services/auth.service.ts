import { Injectable, signal, PLATFORM_ID, Inject } from "@angular/core";
import { HttpClient } from "@angular/common/http";
import { Router } from "@angular/router";
import { Observable, tap } from "rxjs";
import { isPlatformBrowser } from "@angular/common";

export interface User {
  id: number;
  name: string;
  email: string;
  role: string;
  company_id?: number;
  company_name?: string;
}

@Injectable({
  providedIn: "root",
})
export class AuthService {
  private readonly apiUrl = "http://localhost:5001/api/auth";
  private isBrowser: boolean;
  currentUser = signal<User | null>(null);

  constructor(
    private http: HttpClient, 
    private router: Router,
    @Inject(PLATFORM_ID) platformId: object
  ) {
    this.isBrowser = isPlatformBrowser(platformId);
    this.currentUser.set(this.loadUser());
  }

  // Create admin account
  createAdminAccount(adminData: {
    name: string;
    email: string;
    password: string;
    confirmPassword: string;
  }): Observable<any> {
    return this.http.post(`${this.apiUrl}/register/admin`, adminData);
  }

  // Verify OTP
  verifyEmail(userId: number, otp: string): Observable<any> {
    return this.http.post(`${this.apiUrl}/verify-email`, { userId, otp });
  }
  
  // Resend OTP
  resendOTP(email: string, type: string): Observable<any> {
    return this.http.post(`${this.apiUrl}/resend-otp`, { email, type });
  }

  // Create company account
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
  }): Observable<any> {
    return this.http.post(`${this.apiUrl}/register/company`, companyData);
  }

  // Login
  login(email: string, password: string): Observable<any> {
    return this.http.post(`${this.apiUrl}/login`, { email, password }).pipe(
      tap((response: any) => { if (response.data?.token) this.storeSession(response.data); })
    );
  }

  // Forgot password
  forgotPassword(email: string): Observable<any> {
    return this.http.post(`${this.apiUrl}/forgot-password`, { email });
  }

  // Reset password
  resetPassword(data: {
    email: string;
    otp: string;
    newPassword: string;
    confirmNewPassword: string;
  }): Observable<any> {
    return this.http.post(`${this.apiUrl}/reset-password`, data);
  }

  logout() {
    if (this.isBrowser) {
      localStorage.removeItem("token");
      localStorage.removeItem("user");
    }
    this.currentUser.set(null);
    this.router.navigate(['/login']);
  }

  isLoggedIn(): boolean {
    return this.isBrowser && !!localStorage.getItem("token");
  }

  getToken(): string | null {
    return this.isBrowser ? localStorage.getItem("token") : null;
  }

  private storeSession(response: any) {
    if (response.token && this.isBrowser) {
      localStorage.setItem("token", response.token);
      localStorage.setItem("user", JSON.stringify(response.user));
      this.currentUser.set(response.user);
    }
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