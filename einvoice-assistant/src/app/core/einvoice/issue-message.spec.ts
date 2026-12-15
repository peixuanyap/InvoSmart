import { leadInOnly } from './issue-message';

describe('leadInOnly', () => {
  const msg = '4 issues must be fixed before it can be approved. Reject it with these reasons so the author can correct it: A; B; C; and 1 more.';
  it('keeps only the lead-in when the issues are listed', () => {
    expect(leadInOnly(msg, 4)).toBe('4 issues must be fixed before it can be approved. Reject it with these reasons so the author can correct it:');
  });
  it('keeps the whole message when nothing is listed', () => {
    expect(leadInOnly(msg, 0)).toBe(msg);
    expect(leadInOnly('Invoice not found', 2)).toBe('Invoice not found');
  });
});
