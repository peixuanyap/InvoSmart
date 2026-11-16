import { parseAddress } from './address';

// The same cases as the ai-service's tests/test_address.py.
describe('parseAddress', () => {
  it('splits a Malaysian address into street lines, postcode, city, state and country', () => {
    expect(parseAddress('12 Jalan Contoh, Taman Maju, 47300 Petaling Jaya, Selangor')).toEqual({
      line1: '12 Jalan Contoh', line2: 'Taman Maju', line3: '',
      postcode: '47300', city: 'Petaling Jaya', stateCode: '10', stateFrom: 'printed', countryCode: 'MYS',
    });
  });

  it('reads an address pointed at line by line', () => {
    const a = parseAddress('Lot 7\nJalan Industri 2\n81100 Johor Bahru\nJohor');
    expect([a?.line1, a?.line2, a?.city, a?.stateCode, a?.postcode]).toEqual(['Lot 7', 'Jalan Industri 2', 'Johor Bahru', '01', '81100']);
  });

  it('keeps a town named like a state', () => {
    expect(parseAddress('Lot 5, Jalan Industri 3, 81100 Johor Bahru')).toMatchObject({ city: 'Johor Bahru', stateCode: '01' });
    expect(parseAddress('8 Jalan Lain, 50450 Kuala Lumpur')).toMatchObject({ line1: '8 Jalan Lain', city: 'Kuala Lumpur', stateCode: '14' });
  });

  it('works the state out from the postcode and marks it so', () => {
    expect(parseAddress('No 3, Jln SS2/24, 47300 Petaling Jaya')).toMatchObject({ stateCode: '10', stateFrom: 'postcode', countryCode: 'MYS' });
  });

  it('handles foreign and template addresses', () => {
    expect(parseAddress('10 Orchard Road, Singapore 238826')).toMatchObject({ postcode: '238826', countryCode: 'SGP', stateCode: '17' });
    expect(parseAddress('123 Anywhere St., Any City, ST 12345')).toMatchObject({
      line1: '123 Anywhere St.', postcode: '12345', city: 'Any City', stateCode: '', countryCode: '',
    });
  });

  it('returns null for nothing', () => {
    expect(parseAddress('')).toBeNull();
    expect(parseAddress(null)).toBeNull();
  });
});
