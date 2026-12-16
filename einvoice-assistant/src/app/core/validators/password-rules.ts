// The one definition of a strong password, used by Register, Accept invite and
// Reset password for both the checklist ticks and the form validator, so a tick
// can never disagree with whether the password is accepted. The backend
// (authController.js) applies the same rules.
import { AbstractControl, ValidationErrors } from '@angular/forms';

/** Any symbol counts as a special character: not a letter, digit or space. */
export const SPECIAL_CHAR = /[^A-Za-z0-9\s]/;

export interface PasswordChecks {
  longEnough: boolean;
  upper: boolean;
  lower: boolean;
  number: boolean;
  special: boolean;
}

export const passwordChecks = (value: string | null | undefined): PasswordChecks => {
  const v = value ?? '';
  return {
    longEnough: v.length >= 8,
    upper: /[A-Z]/.test(v),
    lower: /[a-z]/.test(v),
    number: /\d/.test(v),
    special: SPECIAL_CHAR.test(v),
  };
};

export const isStrongPassword = (value: string | null | undefined): boolean =>
  Object.values(passwordChecks(value)).every(Boolean);

export function passwordStrength(control: AbstractControl): ValidationErrors | null {
  const v = control.value as string;
  if (!v) return null;
  return isStrongPassword(v) ? null : { weakPassword: true };
}
