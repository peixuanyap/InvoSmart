// Postcode formats by country (ISO 3166-1 alpha-3).
// Same table as backend/src/services/postcodes.js: a Malaysian postcode is 5
// digits, but a foreign buyer or supplier uses its own country's format.
// Countries not listed are not checked.

import { AbstractControl, ValidationErrors, ValidatorFn } from '@angular/forms';

interface PostcodeFormat { re: RegExp; rule: string; example: string; name: string; }

export const POSTCODE_FORMATS: Record<string, PostcodeFormat> = {
  MYS: { re: /^\d{5}$/i, rule: "5 digits", example: "50480", name: "Malaysia" },
  SGP: { re: /^\d{6}$/i, rule: "6 digits", example: "018956", name: "Singapore" },
  IDN: { re: /^\d{5}$/i, rule: "5 digits", example: "10110", name: "Indonesia" },
  THA: { re: /^\d{5}$/i, rule: "5 digits", example: "10200", name: "Thailand" },
  BRN: { re: /^[A-Z]{2}\d{4}$/i, rule: "2 letters and 4 digits", example: "BS8811", name: "Brunei" },
  PHL: { re: /^\d{4}$/i, rule: "4 digits", example: "1000", name: "the Philippines" },
  VNM: { re: /^\d{6}$/i, rule: "6 digits", example: "100000", name: "Vietnam" },
  KHM: { re: /^\d{5,6}$/i, rule: "5 or 6 digits", example: "120101", name: "Cambodia" },
  MMR: { re: /^\d{5}$/i, rule: "5 digits", example: "11181", name: "Myanmar" },
  LAO: { re: /^\d{5}$/i, rule: "5 digits", example: "01000", name: "Laos" },
  CHN: { re: /^\d{6}$/i, rule: "6 digits", example: "100000", name: "China" },
  TWN: { re: /^\d{3}(\d{2,3})?$/i, rule: "3, 5 or 6 digits", example: "100", name: "Taiwan" },
  JPN: { re: /^\d{3}-?\d{4}$/i, rule: "7 digits (123-4567)", example: "100-0001", name: "Japan" },
  KOR: { re: /^\d{5}$/i, rule: "5 digits", example: "03187", name: "South Korea" },
  IND: { re: /^\d{6}$/i, rule: "6 digits", example: "110001", name: "India" },
  PAK: { re: /^\d{5}$/i, rule: "5 digits", example: "44000", name: "Pakistan" },
  BGD: { re: /^\d{4}$/i, rule: "4 digits", example: "1000", name: "Bangladesh" },
  LKA: { re: /^\d{5}$/i, rule: "5 digits", example: "00100", name: "Sri Lanka" },
  SAU: { re: /^\d{5}(-\d{4})?$/i, rule: "5 digits", example: "11564", name: "Saudi Arabia" },
  AUS: { re: /^\d{4}$/i, rule: "4 digits", example: "2000", name: "Australia" },
  NZL: { re: /^\d{4}$/i, rule: "4 digits", example: "6011", name: "New Zealand" },
  USA: { re: /^\d{5}(-\d{4})?$/i, rule: "5 digits or ZIP+4 (12345-6789)", example: "94105", name: "the United States" },
  CAN: { re: /^[A-Z]\d[A-Z] ?\d[A-Z]\d$/i, rule: "letter-digit-letter digit-letter-digit", example: "K1A 0B1", name: "Canada" },
  GBR: { re: /^[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}$/i, rule: "UK format (SW1A 1AA)", example: "SW1A 1AA", name: "the United Kingdom" },
  DEU: { re: /^\d{5}$/i, rule: "5 digits", example: "10115", name: "Germany" },
  FRA: { re: /^\d{5}$/i, rule: "5 digits", example: "75001", name: "France" },
  NLD: { re: /^\d{4} ?[A-Z]{2}$/i, rule: "4 digits and 2 letters", example: "1012 AB", name: "the Netherlands" },
  ITA: { re: /^\d{5}$/i, rule: "5 digits", example: "00184", name: "Italy" },
  ESP: { re: /^\d{5}$/i, rule: "5 digits", example: "28001", name: "Spain" },
  CHE: { re: /^\d{4}$/i, rule: "4 digits", example: "8001", name: "Switzerland" },
};

/** Countries whose addresses always carry a postcode. */
export const POSTCODE_REQUIRED = new Set(['MYS']);

export function checkPostcode(value: unknown, country = 'MYS'): string | null {
  const s = String(value ?? '').trim();
  const code = String(country || 'MYS').trim().toUpperCase();
  if (!s) return POSTCODE_REQUIRED.has(code) ? 'Postcode is required' : null;
  const f = POSTCODE_FORMATS[code];
  if (code === 'MYS' && /^00/.test(s)) return 'Malaysian postcodes start from 01000, e.g. 50480';
  if (!f || f.re.test(s)) return null;
  return `Postcode for ${f.name} must be ${f.rule}, e.g. ${f.example}`;
}

/**
 * Validator for a postcode control that follows the country chosen in a
 * sibling control. Re-run it when the country changes
 * (postcode.updateValueAndValidity()).
 *
 * Options, for an address that is itself optional (e.g. shipping):
 *   optional  – a blank postcode is fine, even for Malaysia
 *   activeWhen – name of a sibling checkbox; when it is off the address is
 *                hidden and not checked at all
 */
export function postcodeForCountry(
  countryControlName = 'country',
  opts: { optional?: boolean; activeWhen?: string } = {},
): ValidatorFn {
  return (c: AbstractControl): ValidationErrors | null => {
    if (opts.activeWhen && !c.parent?.get(opts.activeWhen)?.value) return null;
    if (opts.optional && !String(c.value ?? '').trim()) return null;
    const country = c.parent?.get(countryControlName)?.value || 'MYS';
    const msg = checkPostcode(c.value, country);
    return msg ? { lhdn: msg } : null;
  };
}
