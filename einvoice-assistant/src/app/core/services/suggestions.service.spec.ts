import { termsFromNote } from './suggestions.service';

describe('termsFromNote', () => {
  it('reads the stored payment terms back into the form', () => {
    expect(termsFromNote('Net 45 days')).toEqual({ paymentTermType: 'net', paymentDays: 45 });
    expect(termsFromNote('End of month')).toEqual({ paymentTermType: 'eom', paymentDays: 0 });
    expect(termsFromNote('Cash on delivery')).toEqual({ paymentTermType: 'cod', paymentDays: 0 });
    expect(termsFromNote('[{"termType":"net","days":14}]')).toEqual({ paymentTermType: 'net', paymentDays: 14 });
    expect(termsFromNote('')).toBeNull();
  });
});
