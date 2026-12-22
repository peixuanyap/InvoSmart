import { Directive, DestroyRef, HostListener, OnInit, inject } from '@angular/core';
import { NgControl } from '@angular/forms';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';

/** Keeps digits only: "03-7800 1234" -> "0378001234". */
export const digitsOnly = (v: unknown): string => String(v ?? '').replace(/\D/g, '');

/**
 * A phone field that takes digits only: letters, spaces, "+", "-" and
 * brackets cannot be typed, and are dropped from a paste or from a value
 * filled in by the app (a phone number read off a receipt). LHDN stores the
 * number as digits anyway (normalisePhone on the server).
 *
 *   <input formControlName="phone" appDigitsOnly inputmode="numeric">
 */
@Directive({ selector: '[appDigitsOnly]', standalone: true })
export class DigitsOnlyDirective implements OnInit {
  private readonly control = inject(NgControl, { self: true });
  private readonly destroyRef = inject(DestroyRef);

  ngOnInit() {
    const c = this.control.control;
    if (!c) return;
    const clean = () => {
      const v = c.value;
      if (v == null || v === '') return;
      const d = digitsOnly(v);
      if (d !== String(v)) c.setValue(d);
    };
    clean();
    c.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(clean);
  }

  /**
   * Refuse a typed letter or space. Text with digits in it (a pasted or
   * autofilled "+60 3-7800 1234") goes in and is cleaned to its digits above.
   */
  @HostListener('beforeinput', ['$event'])
  onBeforeInput(e: InputEvent) {
    if (e.inputType?.startsWith('insert') && e.data && !/\d/.test(e.data)) e.preventDefault();
  }
}
