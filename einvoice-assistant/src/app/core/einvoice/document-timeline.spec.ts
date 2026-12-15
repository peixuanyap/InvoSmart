import { shortLhdnReason, DocumentEvent, documentTimeline } from './document-timeline';

describe('documentTimeline', () => {
  const base = { status: 'validated', created_at: '2026-12-01T01:00:00Z', created_by_name: 'Pei Xuan', updated_at: '2026-12-02T03:00:00Z' };

  it('lists the stored steps in time order, with their times', () => {
    const t = documentTimeline({ ...base, pending_since: '2026-12-01T02:00:00Z', approved_at: '2026-12-02T02:00:00Z',
      approved_by_name: 'Tan', validation_datetime: '2026-12-02T03:00:00Z' });
    expect(t.map((e) => e.title)).toEqual(['Created by Pei Xuan', 'Sent for approval', 'Approved by Tan', 'Validated by LHDN']);
    expect(t[2].at).toBe('2026-12-02T02:00:00Z');
  });

  it('does not claim an approval that has not happened', () => {
    const t = documentTimeline({ ...base, status: 'draft', updated_at: '2026-12-01T05:00:00Z' });
    expect(t.map((e) => e.title)).toEqual(['Created by Pei Xuan', 'Last updated']);
  });

  it('shows a rejection with its reason, without a time it does not have', () => {
    const t = documentTimeline({ ...base, status: 'rejected', rejection_reason: 'Wrong client TIN', updated_at: base.created_at });
    expect(t.at(-1)).toEqual({ kind: 'rejected', title: 'Rejected', at: null, note: 'Wrong client TIN', tone: 'bad' });
  });

  const ev = (id: number, event: string, at: string, o: Partial<DocumentEvent> = {}): DocumentEvent =>
    ({ id, event, actor_id: 1, actor_name: 'Pei Xuan', at, note: null, changes: null, ...o });

  it('with a full history, shows every step: rejections and edits included', () => {
    const t = documentTimeline({ ...base, status: 'approved', approved_at: '2026-12-02T06:30:00Z', approved_by_name: 'Tan', events: [
      ev(1, 'created', '2026-12-01T01:00:00Z'),
      ev(2, 'sent_for_approval', '2026-12-01T02:00:00Z'),
      ev(3, 'rejected', '2026-12-02T02:42:00Z', { actor_name: 'Tan', note: 'Wrong client TIN' }),
      ev(4, 'edited', '2026-12-02T03:05:00Z', { changes: { fields: { Client: { from: 'Maju Jaya', to: 'Ah Seng' }, Total: { from: '3440.00', to: '3240.00' } }, lines: { from: 2, to: 3, changed: 1 } } }),
      ev(5, 'approved', '2026-12-02T06:30:00Z', { actor_name: 'Tan' }),
    ] });
    expect(t.map((e) => e.title)).toEqual([
      'Created by Pei Xuan', 'Sent for approval by Pei Xuan', 'Rejected by Tan', 'Edited by Pei Xuan', 'Approved by Tan']);
    expect(t[2].note).toBe('Wrong client TIN');
    expect(t[3].note).toBe('Client: Maju Jaya → Ah Seng · Total: RM 3,440.00 → RM 3,240.00 · 3 lines (was 2)');
  });

  it('keeps the order things happened when LHDN\'s validation time reads a moment earlier', () => {
    const t = documentTimeline({ ...base, events: [
      ev(1, 'created', '2026-12-15T04:30:00Z'),
      ev(2, 'approved', '2026-12-15T04:53:05Z', { actor_name: 'Tan' }),
      ev(3, 'submitted_to_lhdn', '2026-12-15T04:53:06Z', { actor_name: 'Tan' }),
      ev(4, 'lhdn_validated', '2026-12-15T04:53:04Z', { actor_id: null, actor_name: null }),
    ] });
    expect(t.map((e) => e.title)).toEqual(['Created by Pei Xuan', 'Approved by Tan', 'Submitted to LHDN by Tan', 'Validated by LHDN']);
  });

  it('an older document mixes what its row says with the events recorded since', () => {
    const t = documentTimeline({ ...base, status: 'validated', approved_at: '2026-12-01T05:00:00Z', approved_by_name: 'Tan',
      events: [ev(9, 'lhdn_validated', '2026-12-03T01:00:00Z', { actor_id: null, actor_name: null })], updated_at: '2026-12-03T01:00:00Z' });
    expect(t.map((e) => e.title)).toEqual(['Created by Pei Xuan', 'Approved by Tan', 'Validated by LHDN']);
  });

  it('shortens LHDN\'s rejection message for the Activity list', () => {
    const raw = 'Rejected by LHDN: Step05-Taxpayer Profile Validator: Step05-Invalid Taxpayer Profile Validator [Error05]; ' +
      'Step05-Taxpayer Profile Validator: Buyer TIN is invalid. Kindly use the Search TIN function to get the correct TIN ' +
      'Please refer to https://sdk.myinvois.hasil.gov.my/documentvalidationrules/taxpayer-validator-error/#ERR406 ' +
      '(document.Invoice.AccountingCustomerParty.Party.PartyIdentification.ID)';
    expect(shortLhdnReason(raw)).toBe('Buyer TIN is invalid. Kindly use the Search TIN function to get the correct TIN');
    expect(shortLhdnReason('Wrong client')).toBe('Wrong client');
  });
});
