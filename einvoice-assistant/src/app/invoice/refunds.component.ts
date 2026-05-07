import { Component } from '@angular/core';
import { DocumentListComponent } from './document-list/document-list.component';
 
@Component({
  selector: 'app-refunds',
  standalone: true,
  imports: [DocumentListComponent],
  template: `<app-document-list docType="refund" />`
})
export class RefundsComponent {}