// capture/phone-capture.component.ts
// The page a phone opens from the QR code on the laptop: take one photo of the
// receipt and send it. No sign-in — the single-use link is the permission.
import { Component, OnDestroy, OnInit, inject, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { HttpErrorResponse } from '@angular/common/http';
import { CaptureService } from '../core/services/capture.service';

type View = 'checking' | 'open' | 'preview' | 'sending' | 'sent' | 'used' | 'expired' | 'error';

/** Photos above this size or side are scaled down before sending. */
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_SIDE = 4000;

@Component({
  selector: 'app-phone-capture',
  standalone: true,
  templateUrl: './phone-capture.component.html',
  styleUrls: ['./phone-capture.component.css'],
})
export class PhoneCaptureComponent implements OnInit, OnDestroy {
  private readonly route = inject(ActivatedRoute);
  private readonly capture = inject(CaptureService);

  view = signal<View>('checking');
  previewUrl = signal('');
  error = signal('');
  private token = '';
  private photo: File | null = null;

  ngOnInit() {
    this.token = this.route.snapshot.paramMap.get('token') ?? '';
    if (typeof window === 'undefined') return;
    this.capture.phoneStatus(this.token).subscribe({
      next: (s) => this.view.set(s.state === 'open' ? 'open' : s.state),
      error: () => this.view.set('expired'),
    });
  }

  ngOnDestroy() { this.clearPreview(); }

  onPhoto(ev: Event) {
    const input = ev.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    this.clearPreview();
    this.photo = file;
    this.previewUrl.set(file.type.startsWith('image/') ? URL.createObjectURL(file) : '');
    this.error.set('');
    this.view.set('preview');
  }

  retake() {
    this.clearPreview();
    this.photo = null;
    this.view.set('open');
  }

  async send() {
    if (!this.photo) return;
    this.view.set('sending');
    let body: Blob = this.photo;
    let name = this.photo.name || 'phone-photo.jpg';
    try {
      const smaller = await shrink(this.photo);
      if (smaller) { body = smaller; name = name.replace(/\.\w+$/, '') + '.jpg'; }
    } catch { /* send the original */ }

    this.capture.phoneUpload(this.token, body, name).subscribe({
      next: () => { this.clearPreview(); this.view.set('sent'); },
      error: (e: HttpErrorResponse) => {
        if (e.status === 410 || e.status === 404) return this.view.set('expired');
        if (e.status === 409) return this.view.set('used');
        this.error.set(e.error?.message || 'The photo could not be sent. Check your connection and try again.');
        this.view.set('preview');
      },
    });
  }

  private clearPreview() {
    const u = this.previewUrl();
    if (u) URL.revokeObjectURL(u);
    this.previewUrl.set('');
  }
}

/** A JPEG copy of a large photo, or null when the original is small enough. */
async function shrink(file: File): Promise<Blob | null> {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return null;
  const bmp = await createImageBitmap(file);
  const side = Math.max(bmp.width, bmp.height);
  if (file.size <= MAX_BYTES && side <= MAX_SIDE) { bmp.close?.(); return null; }
  const k = Math.min(1, MAX_SIDE / side);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * k);
  canvas.height = Math.round(bmp.height * k);
  canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close?.();
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.9));
}
