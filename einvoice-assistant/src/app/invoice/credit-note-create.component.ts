import { Component } from '@angular/core';
import { AdjustmentCreateComponent } from './adjustment-create/adjustment-create.component';

@Component({
  selector: 'app-credit-note-create',
  standalone: true,
  imports: [AdjustmentCreateComponent],
  template: `<app-adjustment-create />`
})
export class CreditNoteCreateComponent {}