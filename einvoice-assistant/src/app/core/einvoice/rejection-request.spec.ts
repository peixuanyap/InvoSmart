import { rejectionPending, shownStatus } from './rejection-request';

describe('rejection request', () => {
  const now = Date.parse('2026-12-15T08:00:00Z');
  const doc = (validatedHoursAgo: number) => ({
    status: 'validated',
    validation_datetime: new Date(now - validatedHoursAgo * 3600e3).toISOString(),
    lhdn_rejection_requested_at: new Date(now - (validatedHoursAgo - 1) * 3600e3).toISOString(),
  });

  it('is pending inside the 72 hours after validation', () => {
    expect(rejectionPending(doc(10), now)).toBe(true);
  });
  it('lapses after 72 hours: the document stays valid', () => {
    expect(rejectionPending(doc(80), now)).toBe(false);
  });
  it('never applies to a cancelled document', () => {
    expect(rejectionPending({ ...doc(10), status: 'cancelled' }, now)).toBe(false);
  });
  it('shows the plain status when there is no request', () => {
    expect(shownStatus({ status: 'validated' })).toBe('validated');
  });
});
