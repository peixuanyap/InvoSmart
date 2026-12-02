// frontend/src/app/core/einvoice/approval-result.ts
// What to tell the user after an approval. With Invoice Defaults →
// "Auto-validate upon approval" on, the server also sends the document to
// LHDN and returns what happened as `lhdn` (null when the switch is off).
import { ModalConfig } from '../components/confirm-modal.component';

export interface ApprovalLhdn {
  outcome: 'validated' | 'submitted' | 'rejected' | 'invalid_local' | 'not_connected' | 'error' | string;
  message: string;
  uuid?: string | null;
  longId?: string | null;
  signed?: boolean;
  pending?: boolean;
  errors?: { message?: string }[];
  reasons?: string[];
}

/** The dialog to show after approving, or null when there is nothing to add. */
export const approvalResultModal = (lhdn: ApprovalLhdn | null | undefined): ModalConfig | null => {
  if (!lhdn) return null;
  switch (lhdn.outcome) {
    case 'validated':
      return {
        icon: 'verified', variant: 'success', title: 'Approved and validated by LHDN', message: lhdn.message,
        details: [`UUID: ${lhdn.uuid ?? '—'}`, ...(lhdn.longId ? [`Long ID: ${lhdn.longId}`] : []),
                  ...(lhdn.signed ? ['Digitally signed (document version 1.1)'] : [])],
      };
    case 'submitted':
      return { icon: 'schedule', variant: 'warning', title: 'Approved, LHDN still validating', message: lhdn.message,
               details: [`UUID: ${lhdn.uuid ?? '—'}`] };
    case 'rejected':
      return { icon: 'gpp_bad', variant: 'danger', title: 'Approved, but LHDN rejected it', message: lhdn.message,
               details: lhdn.reasons ?? [] };
    case 'invalid_local':
      return { icon: 'rule', variant: 'warning', title: 'Approved, not sent to LHDN', message: lhdn.message,
               details: (lhdn.errors ?? []).map((e) => e.message || String(e)) };
    default: // not_connected, error
      return { icon: 'info', variant: 'warning', title: 'Approved, not sent to LHDN', message: lhdn.message };
  }
};

/** Shown while the approval (and, if switched on, the LHDN submission) runs. */
export const APPROVING_MODAL: ModalConfig = {
  icon: 'hourglass_top', variant: 'info', title: 'Approving…',
  message: 'If "Auto-validate upon approval" is on, it is also sent to LHDN. This can take a few seconds.',
  acknowledgeOnly: true, confirmLabel: 'Please wait', busy: true,
};
