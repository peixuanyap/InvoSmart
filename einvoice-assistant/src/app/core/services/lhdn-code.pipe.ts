import { Pipe, PipeTransform, inject } from '@angular/core';
import { LhdnLookupService } from '../services/lhdn-lookup.service';

type LhdnTable =
  | 'taxType' | 'classification' | 'country' | 'currency'
  | 'invoiceType' | 'msic' | 'paymentMode' | 'state' | 'uom';

@Pipe({ name: 'lhdnCode', standalone: true, pure: true })
export class LhdnCodePipe implements PipeTransform {
  private lookup = inject(LhdnLookupService);
 
  transform(code: string | null | undefined, table: LhdnTable): string {
    if (!code) return '—';
    switch (table) {
      case 'taxType': return this.lookup.getTaxType(code);
      case 'classification':return this.lookup.getClassification(code);
      case 'country': return this.lookup.getCountry(code);
      case 'currency': return this.lookup.getCurrency(code);
      case 'invoiceType': return this.lookup.getInvoiceType(code);
      case 'msic': return this.lookup.getMsicLabel(code);
      case 'paymentMode': return this.lookup.getPaymentMode(code);
      case 'state': return this.lookup.getState(code);
      case 'uom': return this.lookup.getUom(code);
      default: return code;
    }
  }
}