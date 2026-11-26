// frontend/src/app/core/validators/lhdn.validators.ts
// ─────────────────────────────────────────────────────────────────────────────
// Angular validators mirroring backend/src/services/lhdnValidation.js
//
// These run instantly in the browser so the user gets feedback the moment they
// leave a field, rather than at submit time. The backend runs the SAME rules
// again before anything reaches LHDN — client-side validation is a convenience,
// never the security boundary.
//
// Keep the patterns here in sync with lhdnValidation.js. Where the two could
// drift, the backend wins: it is what actually gates submission.
// ─────────────────────────────────────────────────────────────────────────────

import { AbstractControl, ValidationErrors, ValidatorFn } from '@angular/forms';

// ── Patterns (identical to the backend) ──────────────────────────────────────

const TIN_RE = /^(C|CS|D|E|F|FA|G|IG|J|LE|NR|PT|TA|TC|TN|TR|TP|TJ|LA|EI)\d{8,12}$/i;
const BRN_NEW_RE = /^\d{12}$/;
const BRN_OLD_RE = /^\d{4,10}-?[A-Z]$/i;
const NRIC_RE = /^\d{12}$/;
const PASSPORT_RE = /^[A-Z]{1,2}\d{6,8}$/i;
const ARMY_RE = /^\d{6,12}$/;
const SST_RE = /^([A-Z]\d{2}-\d{4}-\d{8}|\d{15,17}|W\d{2}-\d{4}-\d{8})$/i;
const TTX_RE = /^(\d{3}-\d{4}-\d{8}|\d{15,17})$/;
const PHONE_RE = /^\+?\d{8,20}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[A-Za-z]{2,}$/;
const MSIC_RE = /^\d{5}$/;
const POSTCODE_RE = /^\d{5}$/;
const CURRENCY_RE = /^[A-Z]{3}$/;
const COUNTRY_RE = /^[A-Z]{3}$/;
const CLASSIFICATION_RE = /^\d{3}$/;
/** CertEX authorisation number, e.g. CPT-CCN-W-211111-KL-000002. */
const CERTEX_RE = /^[A-Z]{2,4}(-[A-Z0-9]{1,8}){2,6}$/i;

/** TINs LHDN reserves for specific buyer categories. */
const RESERVED_TINS = new Set([
  'EI00000000010', // General public / consolidated
  'EI00000000020', // Foreign buyer
  'EI00000000030', // Foreign supplier
  'EI00000000040', // Exempted buyer
]);

/** Prefixes that denote a non-individual taxpayer — their TIN must end in 0. */
const NON_INDIVIDUAL_RE = /^(C|D|E|F|J|LE|PT|TA|TC|TN|TR)/;

const isBlank = (v: unknown) =>
  v === null || v === undefined || String(v).trim() === '';
const isNA = (v: unknown) => String(v ?? '').trim().toUpperCase() === 'NA';
const clean = (v: unknown) => String(v ?? '').trim();

/** Strips the formatting humans type into phone fields. */
export const normalisePhone = (v: unknown) => clean(v).replace(/[\s\-()./]/g, '');

/**
 * Wraps a predicate into a ValidatorFn that emits `{ lhdn: message }`.
 * Empty values pass — use Validators.required separately, so a field can be
 * optional without losing its format check.
 */
const rule =
  (test: (value: string) => boolean, message: string, allowNA = true): ValidatorFn =>
  (control: AbstractControl): ValidationErrors | null => {
    const raw = control.value;
    if (isBlank(raw)) return null;
    if (allowNA && isNA(raw)) return null;
    return test(clean(raw)) ? null : { lhdn: message };
  };

// ── Individual validators ────────────────────────────────────────────────────

/**
 * Like Validators.required, but a value of only spaces counts as empty too
 * (Validators.required accepts "   ", and the format rules skip blank values).
 */
export const notBlank: ValidatorFn = (control) =>
  isBlank(control.value) ? { required: true } : null;

export const tinValidator: ValidatorFn = (control) => {
  const raw = control.value;
  if (isBlank(raw)) return null;

  const s = clean(raw).toUpperCase();
  if (RESERVED_TINS.has(s)) return null;

  if (!TIN_RE.test(s)) {
    return {
      lhdn: 'TIN must start with a valid prefix (C, D, E, F, G, IG, J…) followed by 8–12 digits, e.g. C25845632020',
    };
  }
  if (NON_INDIVIDUAL_RE.test(s) && !s.endsWith('0')) {
    return { lhdn: 'Non-individual TINs must end with 0' };
  }
  return null;
};

export const brnValidator = rule(
  (s) => BRN_NEW_RE.test(s.toUpperCase()) || BRN_OLD_RE.test(s.toUpperCase()),
  'Must be 12 digits (e.g. 202001234567) or the legacy format (e.g. 1234567-A)',
);

export const nricValidator: ValidatorFn = (control) => {
  const raw = control.value;
  if (isBlank(raw) || isNA(raw)) return null;

  const s = clean(raw).replace(/-/g, '');
  if (!NRIC_RE.test(s)) {
    return { lhdn: 'NRIC must be exactly 12 digits, e.g. 770625015324' };
  }
  const mm = Number(s.slice(2, 4));
  const dd = Number(s.slice(4, 6));
  if (mm < 1 || mm > 12 || dd < 1 || dd > 31) {
    return { lhdn: 'NRIC contains an invalid date of birth' };
  }
  return null;
};

export const passportValidator = rule(
  (s) => PASSPORT_RE.test(s),
  'Passport must be 1–2 letters followed by 6–8 digits, e.g. A12345678',
);

export const armyValidator = rule(
  (s) => ARMY_RE.test(s),
  'Army number must be 6–12 digits',
);

export const sstValidator = rule(
  (s) => SST_RE.test(s),
  'Must look like W10-1812-32000001, or be 15–17 digits. Use "NA" if not registered',
);

export const tourismTaxValidator = rule(
  (s) => TTX_RE.test(s),
  'Must look like 123-4567-89012345. Use "NA" if not registered',
);

export const phoneValidator: ValidatorFn = (control) => {
  const raw = control.value;
  if (isBlank(raw) || isNA(raw)) return null;

  if (/[A-Za-z]/.test(clean(raw))) {
    return { lhdn: 'Phone number must not contain letters' };
  }
  if (!PHONE_RE.test(normalisePhone(raw))) {
    return {
      lhdn: 'Digits only, 8–20 characters, e.g. 0123456789 or +60123456789',
    };
  }
  return null;
};

export const emailValidator = rule(
  (s) => EMAIL_RE.test(s) && s.length <= 320,
  'Enter a valid email address, e.g. name@company.com',
);

export const msicValidator = rule(
  (s) => MSIC_RE.test(s),
  'MSIC code must be exactly 5 digits, e.g. 46510',
  false,
);

export const postcodeValidator = rule(
  (s) => POSTCODE_RE.test(s),
  'Postcode must be exactly 5 digits, e.g. 50480',
  false,
);

export const currencyValidator = rule(
  (s) => CURRENCY_RE.test(s.toUpperCase()),
  'Must be a 3-letter ISO 4217 code, e.g. MYR',
  false,
);

export const countryValidator = rule(
  (s) => COUNTRY_RE.test(s.toUpperCase()),
  'Must be a 3-letter ISO 3166-1 code, e.g. MYS',
  false,
);

export const classificationValidator = rule(
  (s) => CLASSIFICATION_RE.test(s),
  'Classification code must be exactly 3 digits, e.g. 022',
  false,
);

export const certexValidator = rule(
  (s) => CERTEX_RE.test(s),
  'CertEX number looks like CPT-CCN-W-211111-KL-000002',
);

/**
 * Positive-number validator for quantities and prices.
 * @param allowZero pass true for fields where zero is legitimate (unit price)
 */
export const positiveNumber =
  (allowZero = false): ValidatorFn =>
  (control) => {
    const raw = control.value;
    if (isBlank(raw)) return null;
    const n = Number(raw);
    if (!Number.isFinite(n)) return { lhdn: 'Must be a number' };
    if (allowZero ? n < 0 : n <= 0) {
      return { lhdn: allowZero ? 'Cannot be negative' : 'Must be greater than zero' };
    }
    // LHDN removed support for scientific notation in amount fields.
    if (/e/i.test(String(raw))) {
      return { lhdn: 'Use a plain number, not scientific notation' };
    }
    return null;
  };

/**
 * Picks the right identity validator for the declared registration scheme, so a
 * BRN is never checked against the NRIC rules.
 *
 * Usage: attach to the registration-number control and call
 * `control.updateValueAndValidity()` whenever the scheme dropdown changes.
 */
export const registrationValidator =
  (getType: () => string): ValidatorFn =>
  (control) => {
    switch (clean(getType()).toUpperCase()) {
      case 'BRN': return brnValidator(control);
      case 'NRIC': return nricValidator(control);
      case 'PASSPORT': return passportValidator(control);
      case 'ARMY': return armyValidator(control);
      default: return null;
    }
  };

/** Every validator by name, for generic/dynamic form wiring. */
export const LHDN_VALIDATORS: Record<string, ValidatorFn> = {
  tin: tinValidator,
  brn: brnValidator,
  nric: nricValidator,
  passport: passportValidator,
  army: armyValidator,
  sst: sstValidator,
  ttx: tourismTaxValidator,
  phone: phoneValidator,
  email: emailValidator,
  msic: msicValidator,
  postcode: postcodeValidator,
  currency: currencyValidator,
  country: countryValidator,
  classification: classificationValidator,
  certex: certexValidator,
};

/**
 * Reads the message a control should display.
 * Returns '' when the control is valid, untouched, or still being edited —
 * callers show errors on blur, not while typing.
 */
export const errorMessageOf = (control: AbstractControl | null): string => {
  if (!control || control.valid || !(control.touched || control.dirty)) return '';
  const e = control.errors ?? {};
  if (e['lhdn']) return e['lhdn'] as string;
  if (e['required']) return 'This field is required';
  if (e['email']) return 'Enter a valid email address';
  if (e['minlength']) {
    return `Must be at least ${e['minlength'].requiredLength} characters`;
  }
  if (e['maxlength']) {
    return `Must be at most ${e['maxlength'].requiredLength} characters`;
  }
  if (e['min']) return `Must be at least ${e['min'].min}`;
  if (e['max']) return `Must be at most ${e['max'].max}`;
  return 'Invalid value';
};