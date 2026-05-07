import { Component } from '@angular/core';
import { DocumentListComponent } from './document-list/document-list.component';

@Component({
  selector: 'app-invoices',
  standalone: true,
  imports: [DocumentListComponent],
  template: `<app-document-list docType="invoice" />`
})
export class InvoicesComponent {}