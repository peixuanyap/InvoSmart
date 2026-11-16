// core/einvoice/address.ts
// ─────────────────────────────────────────────────────────────────────────────
// Splits an address the user confirmed on the review step (typed, or pointed
// at on the receipt) into the parts a client profile holds: street lines,
// postcode, city, LHDN state code and country code.
//
// The same rules as the ai-service's app/address.py, so an address the user
// corrects is split exactly like one the ai-service read itself.
// ─────────────────────────────────────────────────────────────────────────────
import type { ReceiptAddress } from '../services/invoice.service';

const STATES: [string, string, string[]][] = [
  ['01', 'Johor', ['johor', 'johore']],
  ['02', 'Kedah', ['kedah']],
  ['03', 'Kelantan', ['kelantan']],
  ['04', 'Melaka', ['melaka', 'malacca']],
  ['05', 'Negeri Sembilan', ['negeri sembilan', 'n sembilan', 'n. sembilan', 'negri sembilan']],
  ['06', 'Pahang', ['pahang']],
  ['07', 'Pulau Pinang', ['pulau pinang', 'penang', 'p pinang', 'p. pinang']],
  ['08', 'Perak', ['perak']],
  ['09', 'Perlis', ['perlis']],
  ['10', 'Selangor', ['selangor', 'selangor darul ehsan']],
  ['11', 'Terengganu', ['terengganu', 'trengganu']],
  ['12', 'Sabah', ['sabah']],
  ['13', 'Sarawak', ['sarawak']],
  ['14', 'Wilayah Persekutuan Kuala Lumpur', ['wilayah persekutuan kuala lumpur', 'w.p. kuala lumpur', 'wp kuala lumpur', 'kuala lumpur']],
  ['15', 'Wilayah Persekutuan Labuan', ['wilayah persekutuan labuan', 'w.p. labuan', 'wp labuan', 'labuan']],
  ['16', 'Wilayah Persekutuan Putrajaya', ['wilayah persekutuan putrajaya', 'w.p. putrajaya', 'wp putrajaya', 'putrajaya']],
];
const NOT_APPLICABLE = '17';
const STATE_FORMS = STATES.flatMap(([code, name, forms]) => forms.map((f) => ({ form: f, code, name })))
  .sort((a, b) => b.form.length - a.form.length);

const COUNTRIES: [string, string, string[]][] = [
  ['MYS', 'Malaysia', ['malaysia']],
  ['SGP', 'Singapore', ['singapore']],
  ['IDN', 'Indonesia', ['indonesia']],
  ['THA', 'Thailand', ['thailand']],
  ['BRN', 'Brunei', ['brunei', 'brunei darussalam']],
  ['CHN', 'China', ['china', 'p.r.c.', 'prc']],
  ['HKG', 'Hong Kong', ['hong kong']],
  ['JPN', 'Japan', ['japan']],
  ['IND', 'India', ['india']],
  ['AUS', 'Australia', ['australia']],
  ['GBR', 'United Kingdom', ['united kingdom', 'u.k.', 'england']],
  ['USA', 'United States', ['united states', 'u.s.a.', 'usa']],
];

/** First two digits of a Malaysian postcode → state, used only when no state is printed. */
const POSTCODE_STATE: [number, number, string][] = [
  [1, 2, '09'], [5, 9, '02'], [10, 14, '07'], [15, 18, '03'], [20, 24, '11'],
  [25, 28, '06'], [30, 36, '08'], [39, 39, '06'], [40, 48, '10'], [49, 49, '06'],
  [50, 60, '14'], [62, 62, '16'], [63, 68, '10'], [69, 69, '06'], [70, 73, '05'],
  [75, 78, '04'], [79, 86, '01'], [87, 87, '15'], [88, 91, '12'], [93, 98, '13'],
];

const CITY_NAMED_LIKE_A_STATE = new Set(['johor bahru', 'kuala lumpur', 'putrajaya', 'labuan', 'melaka',
  'kuala terengganu', 'kuala kedah', 'kuala perlis', 'kuala pahang', 'pulau pinang', 'kota kinabalu']);
const STREET = /\b(st|street|rd|road|ave|avenue|lane|ln|blvd|boulevard|drive|dr|way|place|pl|jalan|jln|lorong|lrg|persiaran|psrn|lebuh|lebuhraya|taman|tmn|kampung|kg|wisma|menara|blok|block|bangunan|bgn|plaza|kompleks|complex|tingkat|floor|level|lot|unit|suite|seksyen|bandar|pusat|industrial|perindustrian|park)\b\.?/i;
const MALAYSIAN_WORDS = /\b(jalan|jln|lorong|taman|tmn|persiaran|kampung|kg|lebuh|bandar|seksyen|wisma|menara|bangunan)\b/i;
const POSTCODE = /(?<![\d-])(\d{5})(?![\d-])/g;
const ANY_POSTCODE = /(?<![\d-])(\d{4,6})(?![\d-])/g;

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const has = (text: string, form: string) => new RegExp(`(?<![a-z])${esc(form)}(?![a-z])`).test(text);

export const stateOf = (text: string): { code: string; name: string } | null => {
  const t = ` ${text.toLowerCase().replace(/\s+/g, ' ')} `;
  const hit = STATE_FORMS.find((s) => has(t, s.form));
  return hit ? { code: hit.code, name: hit.name } : null;
};

const countryOf = (text: string): { code: string; name: string } | null => {
  const t = ` ${text.toLowerCase()} `;
  const hit = COUNTRIES.find(([, , forms]) => forms.some((f) => has(t, f)));
  return hit ? { code: hit[0], name: hit[1] } : null;
};

const lastMatch = (re: RegExp, text: string): string | null => {
  let m: RegExpExecArray | null;
  let last: string | null = null;
  re.lastIndex = 0;
  while ((m = re.exec(text))) last = m[1];
  return last;
};

/** The parts of an address, or null when there is nothing to split. */
export const parseAddress = (value: string | null | undefined): ReceiptAddress | null => {
  const segs = String(value ?? '').split(/\s*(?:,|\n)\s*/).map((s) => s.replace(/^[\s,]+|[\s,]+$/g, '')).filter(Boolean);
  if (!segs.length) return null;
  const text = segs.join(', ');

  const st = stateOf(text);
  let co = countryOf(text);
  let postcode = lastMatch(POSTCODE, text);
  if (!postcode && co && co.code !== 'MYS') postcode = lastMatch(ANY_POSTCODE, text);

  // City: beside the postcode in its segment ("47300 Petaling Jaya"), minus
  // the state; failing that, the segment before ("Any City, ST 12345").
  let city = '';
  if (postcode) {
    const k = segs.findIndex((s) => s.includes(postcode!));
    let rest = segs[k].replace(postcode, ' ').replace(/\s+/g, ' ').replace(/^[\s,.-]+|[\s,.-]+$/g, '');
    if (st && !CITY_NAMED_LIKE_A_STATE.has(rest.toLowerCase())) {
      for (const f of STATE_FORMS) {
        if (f.code === st.code && rest.toLowerCase().endsWith(' ' + f.form)) {
          rest = rest.slice(0, -f.form.length).replace(/[\s,.-]+$/, '');
          break;
        }
      }
      if (STATE_FORMS.some((f) => f.code === st.code && f.form === rest.toLowerCase())) rest = '';
    }
    if (co && co.code !== 'MYS' && rest.toLowerCase() === co.name.toLowerCase()) rest = '';
    if (/[A-Za-z]{3}/.test(rest) && !/^[A-Z]{2}$/.test(rest)) city = rest;
    else if (k > 0 && !STREET.test(segs[k - 1]) && !/\d/.test(segs[k - 1])) city = segs[k - 1];
  }

  let stateCode = '';
  let stateName = '';
  let stateFrom: ReceiptAddress['stateFrom'] = null;
  if (st) {
    stateCode = st.code; stateName = st.name; stateFrom = 'printed';
    co = co ?? { code: 'MYS', name: 'Malaysia' };
  } else if (postcode && (!co || co.code === 'MYS')) {
    const pc = Number(postcode.slice(0, 2));
    const code = POSTCODE_STATE.find(([lo, hi]) => lo <= pc && pc <= hi)?.[2];
    if (code && (co || MALAYSIAN_WORDS.test(text))) {
      stateCode = code;
      stateName = STATES.find(([c]) => c === code)![1];
      stateFrom = 'postcode';
      co = co ?? { code: 'MYS', name: 'Malaysia' };
    }
  }
  if (co && co.code !== 'MYS' && !stateCode) stateCode = NOT_APPLICABLE;

  // Street lines: every segment that is not the postcode / city / state / country part.
  const tail = [postcode, city, stateName].filter(Boolean).map((s) => s!.toLowerCase());
  const street = segs.filter((l) => {
    const t = l.toLowerCase();
    if (tail.some((p) => t.includes(p))) return false;
    if (co && t === co.name.toLowerCase()) return false;
    return !(st && STATE_FORMS.some((f) => f.code === st.code && f.form === t));
  });
  return {
    line1: street[0] || segs[0] || '',
    line2: street[1] || '',
    line3: street.slice(2).join(', '),
    postcode: postcode || '',
    city,
    stateCode,
    stateFrom,
    countryCode: co?.code || '',
  };
};
