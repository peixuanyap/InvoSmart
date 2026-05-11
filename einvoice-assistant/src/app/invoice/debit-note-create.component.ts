import { Component } from '@angular/core';
import { AdjustmentCreateComponent } from './adjustment-create/adjustment-create.component';

@Component({
  selector: 'app-debit-note-create',
  standalone: true,
  imports: [AdjustmentCreateComponent],
  template: `<app-adjustment-create />`
})
export class DebitNoteCreateComponent {}