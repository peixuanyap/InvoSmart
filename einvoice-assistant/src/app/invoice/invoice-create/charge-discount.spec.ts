import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { of } from 'rxjs';
import { InvoiceCreateComponent } from './invoice-create.component';
import { AiService } from '../../core/services/ai.service';
import { InvoiceService } from '../../core/services/invoice.service';

/** "Add service charge or discount": unticked, the amounts stop counting. */
describe('invoice-level charge and discount', () => {
  const setup = () => {
    TestBed.configureTestingModule({
      imports: [InvoiceCreateComponent],
      providers: [
        provideRouter([]), provideHttpClient(), provideHttpClientTesting(),
        { provide: AiService, useValue: { llmOptions: () => of(null), quality: () => of(null) } },
        { provide: InvoiceService, useValue: {} },
      ],
    });
    const c = TestBed.createComponent(InvoiceCreateComponent).componentInstance;
    (c as any).subscribeFormSync();
    c.addItem();
    c.items.at(0).patchValue({ itemName: 'Kimchi Stew', quantity: 1, unitPrice: 78.70, taxType: '06', taxPercent: 0 });
    c.form.patchValue({ showChargeDiscount: true, discountAmount: '0.02', chargeAmount: '' });
    return c;
  };

  it('counts the discount while ticked', () => {
    const c = setup();
    expect(c.discountGiven()).toBe(0.02);
    expect(c.grandTotal()).toBe(78.68);
  });

  it('drops it from the totals and from what is saved when unticked, and keeps it for ticking again', () => {
    const c = setup();
    c.form.patchValue({ showChargeDiscount: false });
    expect(c.discountGiven()).toBe(0);
    expect(c.grandTotal()).toBe(78.70);
    const p = (c as any).buildPayload(true);
    expect(p.discountAmount).toBe(0);
    expect(p.allowanceTotalAmount).toBe(0);
    c.form.patchValue({ showChargeDiscount: true });
    expect(c.grandTotal()).toBe(78.68);
  });
});
