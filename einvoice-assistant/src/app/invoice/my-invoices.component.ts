import { Component } from '@angular/core';
import { DocumentListComponent } from './document-list/document-list.component';

@Component({
  selector: 'app-my-invoices',
  standalone: true,
  imports: [DocumentListComponent],
  template: `
    <app-document-list docType="invoice" [createdByMe]="true" />
    <app-document-list docType="credit_note" [createdByMe]="true" />
    <app-document-list docType="debit_note" [createdByMe]="true" />
    <app-document-list docType="refund" [createdByMe]="true" />
  `,
})
export class MyInvoicesComponent {}
