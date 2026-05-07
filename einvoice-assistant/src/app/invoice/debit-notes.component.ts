import { Component } from '@angular/core';
import { DocumentListComponent } from './document-list/document-list.component';

@Component({
  selector: 'app-debit-notes',
  standalone: true,
  imports: [DocumentListComponent],
  template: `<app-document-list docType="debit_note" />`
})
export class DebitNotesComponent {}