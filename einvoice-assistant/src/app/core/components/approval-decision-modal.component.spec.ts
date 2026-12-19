import { TestBed } from '@angular/core/testing';
import { ApprovalDecisionModalComponent } from './approval-decision-modal.component';

/** The Approve / Reject dialog shared by Pending Approvals and the document pages. */
describe('ApprovalDecisionModalComponent', () => {
  const setup = (action: 'approve' | 'reject') => {
    TestBed.configureTestingModule({ imports: [ApprovalDecisionModalComponent] });
    const fixture = TestBed.createComponent(ApprovalDecisionModalComponent);
    fixture.componentRef.setInput('action', action);
    fixture.componentRef.setInput('docType', 'invoice');
    fixture.componentRef.setInput('docId', 'INV-202612-0003');
    fixture.componentRef.setInput('clientName', 'Kedai Buah');
    fixture.componentRef.setInput('amount', 'RM 3,024.00');
    fixture.detectChanges();
    return fixture;
  };

  it('a rejection needs a reason, and sends it', () => {
    const fixture = setup('reject');
    const el: HTMLElement = fixture.nativeElement;
    expect(el.textContent).toContain('Reject invoice INV-202612-0003?');
    expect(el.textContent).toContain('INV-202612-0003');
    expect(el.textContent).toContain('RM 3,024.00');
    const btn = el.querySelector('.btn-confirm-reject') as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    let sent: string | undefined;
    fixture.componentInstance.confirmed.subscribe((r) => (sent = r));
    const box = el.querySelector('textarea') as HTMLTextAreaElement;
    box.value = '  Wrong buyer ';
    box.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(btn.disabled).toBe(false);
    btn.click();
    expect(sent).toBe('Wrong buyer');
  });

  it('approving asks for nothing more', () => {
    const fixture = setup('approve');
    const el: HTMLElement = fixture.nativeElement;
    expect(el.textContent).toContain('Approve invoice INV-202612-0003?');
    expect(el.querySelector('textarea')).toBeNull();
    let sent: string | undefined;
    fixture.componentInstance.confirmed.subscribe((r) => (sent = r));
    (el.querySelector('.btn-confirm-approve') as HTMLButtonElement).click();
    expect(sent).toBe('');
  });
});
