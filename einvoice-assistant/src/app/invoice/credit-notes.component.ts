import { Component } from '@angular/core';
import { DocumentListComponent } from './document-list/document-list.component';
 
@Component({
  selector: 'app-credit-notes',
  standalone: true,
  imports: [DocumentListComponent],
  template: `<app-document-list docType="credit_note" />`
})
export class CreditNotesComponent {}