import { approvalResultModal } from './approval-result';

/** After approving: what the user is told when the document was also sent to LHDN. */
describe('approvalResultModal', () => {
  it('says nothing extra when auto-submit is off', () => {
    expect(approvalResultModal(null)).toBeNull();
  });
  it('reports a validated document with its UUID', () => {
    const m = approvalResultModal({ outcome: 'validated', message: 'Approved and validated', uuid: 'U1' })!;
    expect(m.variant).toBe('success');
    expect(m.details).toContain('UUID: U1');
  });
  it('lists LHDN’s reasons when it was rejected', () => {
    const m = approvalResultModal({ outcome: 'rejected', message: 'x', reasons: ['Buyer TIN invalid'] })!;
    expect(m.variant).toBe('danger');
    expect(m.details).toEqual(['Buyer TIN invalid']);
  });
  it('explains when the company is not connected yet', () => {
    const m = approvalResultModal({ outcome: 'not_connected', message: 'Approved. It was not sent…' })!;
    expect(m.title).toBe('Approved, not sent to LHDN');
  });
});
