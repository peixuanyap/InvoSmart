import { uniqueFileName } from './invoice-create.component';

/** A second, different file with a name already attached gets "(1)", "(2)"… */
describe('uniqueFileName', () => {
  it('keeps a new name as it is', () => {
    expect(uniqueFileName('receipt.pdf', ['other.pdf'])).toBe('receipt.pdf');
  });
  it('numbers a name already used, ignoring case', () => {
    expect(uniqueFileName('Receipt.pdf', ['receipt.pdf'])).toBe('Receipt (1).pdf');
    expect(uniqueFileName('receipt.pdf', ['receipt.pdf', 'receipt (1).pdf'])).toBe('receipt (2).pdf');
  });
  it('works without an extension', () => {
    expect(uniqueFileName('scan', ['scan'])).toBe('scan (1)');
  });
});
