// core/services/capture.service.ts
// Phone capture: the laptop opens a single-use link (shown as a QR code), the
// phone sends one photo to it, and the laptop collects the photo.
// Backend: routes/captureRoutes.js.
import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpResponse } from '@angular/common/http';
import { Observable, map } from 'rxjs';

export interface CaptureSession { token: string; expiresAt: string; }
export interface CaptureStatus {
  state: 'waiting' | 'uploaded' | 'expired';
  expiresAt?: string;
  fileName?: string;
}
export interface PhoneLinkStatus { state: 'open' | 'used' | 'expired'; expiresAt?: string; }

/** True on phones and tablets, where the browser can open the camera itself. */
export const isPhoneLike = (): boolean => {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) return true;
  // iPadOS reports itself as a Mac, but a Mac has no touch screen.
  return /Macintosh/.test(ua) && (navigator.maxTouchPoints ?? 0) > 1;
};

@Injectable({ providedIn: 'root' })
export class CaptureService {
  private readonly http = inject(HttpClient);
  private readonly api = '/api/capture';

  // ── Laptop (signed in) ──────────────────────────────────────────
  createSession(): Observable<CaptureSession> {
    return this.http.post<CaptureSession>(`${this.api}/sessions`, {});
  }

  status(token: string): Observable<CaptureStatus> {
    return this.http.get<CaptureStatus>(`${this.api}/sessions/${token}`);
  }

  /** The phone's photo as a File, ready for the normal upload flow. */
  takePhoto(token: string): Observable<File> {
    return this.http
      .get(`${this.api}/sessions/${token}/photo`, { observe: 'response', responseType: 'blob' })
      .pipe(map((r: HttpResponse<Blob>) => {
        const blob = r.body as Blob;
        const type = r.headers.get('Content-Type') || blob.type || 'image/jpeg';
        let name = 'phone-photo';
        try { name = decodeURIComponent(r.headers.get('X-File-Name') || '') || name; } catch { /* keep default */ }
        if (!/\.\w+$/.test(name)) name += type === 'application/pdf' ? '.pdf' : `.${type.split('/')[1] || 'jpg'}`;
        return new File([blob], name, { type });
      }));
  }

  cancel(token: string): Observable<void> {
    return this.http.delete<void>(`${this.api}/sessions/${token}`);
  }

  /** The address the phone opens. */
  phoneUrl(token: string): string {
    return `${window.location.origin}/capture/${token}`;
  }

  // ── Phone (no sign-in) ──────────────────────────────────────────
  phoneStatus(token: string): Observable<PhoneLinkStatus> {
    return this.http.get<PhoneLinkStatus>(`${this.api}/phone/${token}`);
  }

  phoneUpload(token: string, file: Blob, fileName: string): Observable<unknown> {
    return this.http.post(`${this.api}/phone/${token}`, file, {
      headers: { 'Content-Type': file.type || 'image/jpeg', 'X-File-Name': encodeURIComponent(fileName) },
    });
  }
}
