import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { PrecheckPanelComponent } from './precheck-panel.component';
import { PrecheckResult, PrecheckService } from './precheck.service';

const result: PrecheckResult = {
  invoiceId: 5, status: 'draft', checkedAt: '2026-12-14T02:00:00Z',
  summary: { errors: 1, warnings: 1, tips: 0, dismissed: 0 },
  ai: { classifier: true, exchangeRate: null },
  findings: [
    { id: 'rule:issue_date:0', severity: 'error', source: 'rule', title: 'LHDN would reject this', message: 'Issue date is 80 hours old', section: 'general',
      fix: { type: 'form', label: "Use today's date", changes: [{ control: 'invoiceDate', value: '2026-12-14' }] } },
    { id: 'smart:tax-type:0', severity: 'warning', source: 'rule', title: "Tax type and rate don't match", message: '6% is a service tax rate', section: 'items', line: 0,
      fix: { type: 'form', label: 'Change to Service Tax (02)', changes: [{ control: 'items.0.taxType', value: '02' }] } },
  ],
};

describe('PrecheckPanelComponent', () => {
  const feedback = vi.fn(() => of({}));
  const setup = (editable = true) => {
    TestBed.configureTestingModule({
      imports: [PrecheckPanelComponent],
      providers: [provideRouter([]), { provide: PrecheckService, useValue: { feedback, verifyTin: vi.fn() } }],
    });
    const fixture = TestBed.createComponent(PrecheckPanelComponent);
    fixture.componentRef.setInput('result', result);
    fixture.componentRef.setInput('editable', editable);
    fixture.detectChanges();
    return fixture;
  };

  it('lists each finding with its fix, and counts what is left to do', () => {
    const el: HTMLElement = setup().nativeElement;
    expect(el.querySelectorAll('.pc-row').length).toBe(2);
    expect(el.textContent).toContain('1 must be fixed');
    expect(el.textContent).toContain('1 to check');
    expect(el.textContent).toContain('Change to Service Tax (02)');
  });

  it('a form fix is handed to the page and remembered as applied', () => {
    const fixture = setup();
    let applied: any;
    fixture.componentInstance.applyFix.subscribe((f) => (applied = f));
    (fixture.nativeElement.querySelectorAll('.pc-row')[1].querySelector('.pc-btn') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(applied.id).toBe('smart:tax-type:0');
    expect(feedback).toHaveBeenCalledWith(5, expect.objectContaining({ id: 'smart:tax-type:0' }), 'applied');
    expect(fixture.nativeElement.textContent).toContain('Changed in the form');
  });

  it('a finding with choices shows each as a button and hands over the one pressed', () => {
    const tens = { type: 'form' as const, label: 'Sales Tax 10%', changes: [{ control: 'items.0.taxType', value: '01' }, { control: 'items.0.taxPercent', value: 10 }] };
    const svc = { type: 'form' as const, label: 'Service Tax 6%', changes: [{ control: 'items.0.taxType', value: '02' }] };
    TestBed.configureTestingModule({
      imports: [PrecheckPanelComponent],
      providers: [provideRouter([]), { provide: PrecheckService, useValue: { feedback, verifyTin: vi.fn() } }],
    });
    const fixture = TestBed.createComponent(PrecheckPanelComponent);
    fixture.componentRef.setInput('result', { ...result, summary: { errors: 0, warnings: 1, tips: 0, dismissed: 0 }, findings: [
      { id: 'smart:tax-type:6', severity: 'warning', source: 'rule', title: "Sales tax rate doesn't match", message: 'Lines 1 and 2: Sales Tax (01) at 6%.', section: 'items', line: 0, lines: [0, 1], fix: tens, choices: [tens, svc] },
    ] });
    fixture.componentRef.setInput('editable', true);
    fixture.detectChanges();
    let applied: any;
    fixture.componentInstance.applyFix.subscribe((f) => (applied = f));
    const btns = [...fixture.nativeElement.querySelectorAll('.pc-row .pc-btn')] as HTMLButtonElement[];
    expect(btns.map((b) => b.textContent!.trim())).toEqual(['Sales Tax 10%', 'Service Tax 6%']);
    btns[1].click();
    expect(applied.fix).toEqual(svc);
    expect(fixture.nativeElement.textContent).toContain('line 1 first');
  });

  it('a warning can be dismissed; an error cannot', () => {
    const fixture = setup();
    const dismiss = [...fixture.nativeElement.querySelectorAll('.pc-link')].filter((b: any) => b.textContent.trim() === 'Dismiss');
    expect(dismiss.length).toBe(1);
    (dismiss[0] as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('.pc-list > .pc-row').length).toBe(1);
    expect(fixture.nativeElement.textContent).toContain('Show 1 dismissed');
  });

  it('outside the editor, form fixes are described rather than offered', () => {
    const el: HTMLElement = setup(false).nativeElement;
    expect(el.querySelectorAll('.pc-row .pc-btn').length).toBe(0);
    expect(el.textContent).toContain('In the editor:');
  });
});
