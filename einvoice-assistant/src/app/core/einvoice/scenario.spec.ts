import {
  applyNoTin,
  counterpartyOptions,
  isMyKad,
  matchCounterparty,
  matchByName,
  buyerDraftFromReceipt,
  scenarioFor,
  supplierDraftFromReceipt,
  typeCodeFor,
  type ExtractedParties,
} from './scenario';

const parties = (over: Partial<ExtractedParties> = {}): ExtractedParties => ({
  supplierName: 'Sample Hardware Trading',
  supplierTin: 'C20880050010',
  supplierRegNo: '201901234567',
  supplierSst: null,
  supplierPhone: '0312345678',
  buyerName: 'Sample Customer Sdn Bhd',
  ...over,
});

const clients = [
  { id: 1, name: 'Sample Customer Sdn Bhd', tin: 'C11111111110', category: 'company' },
  { id: 2, name: 'Sample Hardware Trading', tin: 'C20880050010', category: 'company' },
  { id: 3, name: 'General Public', tin: 'EI00000000010', category: 'general_public' },
  { id: 4, name: 'Other Name', tin: 'C99999999990', category: 'company', registration_no: '201901234567' },
];

describe('scenario ↔ document type', () => {
  it('maps selling to 01 and buying to 11', () => {
    expect(typeCodeFor('selling')).toBe('01');
    expect(typeCodeFor('buying')).toBe('11');
    expect(scenarioFor('11')).toBe('buying');
    expect(scenarioFor('12')).toBe('buying');
    expect(scenarioFor('01')).toBe('selling');
  });
});

describe('counterpartyOptions', () => {
  it('never offers General Public as a self-billed supplier', () => {
    expect(counterpartyOptions(clients, 'buying').map((c) => c.id)).toEqual([1, 2, 4]);
    expect(counterpartyOptions(clients, 'selling').length).toBe(4);
  });
});

describe('matchCounterparty', () => {
  it('selling: picks the customer from the buyer name, never the supplier', () => {
    expect(matchCounterparty(clients, 'selling', parties())?.id).toBe(1);
    expect(matchCounterparty(clients, 'selling', parties({ buyerName: null }))).toBeUndefined();
  });

  it("selling: the customer's TIN, then its registration number, win over its name", () => {
    expect(matchCounterparty(clients, 'selling', parties({ buyerName: 'Typo Name', buyerTin: 'C11111111110' }))?.id).toBe(1);
    expect(matchCounterparty(clients, 'selling', parties({ buyerName: 'Typo Name', buyerRegNo: '201901234567' }))?.id).toBe(4);
    // The supplier's numbers (that is us) never pick the customer.
    expect(matchCounterparty(clients, 'selling', parties({ buyerName: null, supplierTin: 'C11111111110' }))).toBeUndefined();
  });

  it('buying: picks the seller by TIN first', () => {
    expect(matchCounterparty(clients, 'buying', parties({ supplierName: 'Typo Name' }))?.id).toBe(2);
  });

  it('buying: falls back to registration number, then name', () => {
    expect(matchCounterparty(clients, 'buying', parties({ supplierTin: null }))?.id).toBe(4);
    expect(
      matchCounterparty(clients, 'buying', parties({ supplierTin: null, supplierRegNo: null }))?.id,
    ).toBe(2);
  });

  it('buying: ignores a general TIN printed on the receipt', () => {
    const m = matchCounterparty(clients, 'buying', parties({ supplierTin: 'EI00000000010', supplierRegNo: null, supplierName: 'Nobody' }));
    expect(m).toBeUndefined();
  });
});

describe('matchByName', () => {
  const pool = [
    { id: 10, name: 'Sample Customer Sdn. Bhd.' },
    { id: 11, name: 'Alpha Trading (M) Sdn Bhd' },
    { id: 12, name: 'Alpha Trading Supplies' },
    { id: 13, name: 'Beta & Sons Enterprise' },
  ];

  it('ignores case, punctuation and legal suffixes', () => {
    expect(matchByName(pool, 'SAMPLE CUSTOMER SDN BHD')?.id).toBe(10);
    expect(matchByName(pool, 'Beta and Sons')?.id).toBe(13);
  });

  it('falls back to a single contains-match only', () => {
    expect(matchByName(pool, 'Sample Customer')?.id).toBe(10);
    expect(matchByName(pool, 'Alpha')).toBeUndefined();
    expect(matchByName(pool, 'Unknown Buyer')).toBeUndefined();
    expect(matchByName(pool, '')).toBeUndefined();
  });

  it('selling matches the buyer loosely too', () => {
    expect(matchCounterparty(clients, 'selling', parties({ buyerName: 'sample customer sdn. bhd.' }))?.id).toBe(1);
  });
});

describe('buyerDraftFromReceipt', () => {
  it('fills the phone printed in the buyer block, and none when there is none', () => {
    expect(buyerDraftFromReceipt({ ...parties(), buyerPhone: '+123-456-7891' }).phone).toBe('+123-456-7891');
    expect(buyerDraftFromReceipt(parties()).phone).toBe('');
  });

  it('prefills the name, and no numbers when the receipt prints none', () => {
    expect(buyerDraftFromReceipt(parties()).name).toBe('Sample Customer Sdn Bhd');
    expect(buyerDraftFromReceipt(parties()).tin).toBe('');
    expect(buyerDraftFromReceipt(parties()).sst).toBe('NA');
  });

  it("prefills the TIN, registration and SST printed in the customer's block", () => {
    const d = buyerDraftFromReceipt(parties({ buyerTin: 'C00000000611', buyerRegNo: '202600000611', buyerSst: 'B16-1809-32000611' }));
    expect(d).toEqual({
      category: 'company', name: 'Sample Customer Sdn Bhd', tin: 'C00000000611',
      registrationType: 'BRN', registrationNo: '202600000611', sst: 'B16-1809-32000611', phone: '', email: '',
    });
  });
});

describe('supplierDraftFromReceipt', () => {
  it('prefills a company seller from the receipt', () => {
    const d = supplierDraftFromReceipt(parties());
    expect(d).toEqual({
      category: 'company', name: 'Sample Hardware Trading', tin: 'C20880050010',
      registrationType: 'BRN', registrationNo: '201901234567', sst: 'NA', phone: '0312345678', email: '',
    });
  });

  it('treats an IG TIN as an individual', () => {
    expect(supplierDraftFromReceipt(parties({ supplierTin: 'IG12345678901', supplierRegNo: null })).category).toBe('individual');
  });
});

describe('applyNoTin', () => {
  const base = supplierDraftFromReceipt(parties({ supplierTin: null, supplierRegNo: null }));

  it('foreign buyer → EI00000000020', () => {
    expect(applyNoTin(base, 'foreign', '', 'buyer').tin).toBe('EI00000000020');
  });

  it('foreign seller → EI00000000030 and NA registration', () => {
    const d = applyNoTin(base, 'foreign');
    expect(d.tin).toBe('EI00000000030');
    expect(d.category).toBe('foreign_company');
    expect(d.registrationType).toBe('NA');
    expect(d.registrationNo).toBe('NA');
  });

  it('Malaysian individual → EI00000000010 with the MyKad as NRIC', () => {
    const d = applyNoTin(base, 'malaysian_individual', '900101-14-5678');
    expect(d).toMatchObject({ category: 'individual', tin: 'EI00000000010', registrationType: 'NRIC', registrationNo: '900101145678' });
  });

  it('none → unchanged', () => {
    expect(applyNoTin(base, 'none')).toEqual(base);
  });
});

describe('isMyKad', () => {
  it('accepts 12 digits with a valid birth date', () => {
    expect(isMyKad('900101-14-5678')).toBe(true);
    expect(isMyKad('901301145678')).toBe(false);
    expect(isMyKad('000000000000')).toBe(false);
    expect(isMyKad('12345')).toBe(false);
  });
});

import { tinConfirmed } from './scenario';
describe('tinConfirmed', () => {
  it('offers clients LHDN confirmed, and general TINs', () => {
    expect(tinConfirmed({ tin: 'C1234567890', tin_validated: true })).toBe(true);
    expect(tinConfirmed({ tin: 'EI00000000010', tin_validated: null })).toBe(true);
  });
  it('leaves out clients not checked, or refused', () => {
    expect(tinConfirmed({ tin: 'C1234567890', tin_validated: null })).toBe(false);
    expect(tinConfirmed({ tin: 'C1234567890', tin_validated: false })).toBe(false);
  });
});
