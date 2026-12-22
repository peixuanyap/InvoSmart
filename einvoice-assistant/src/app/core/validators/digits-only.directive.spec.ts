import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { DigitsOnlyDirective, digitsOnly } from './digits-only.directive';

@Component({
  standalone: true,
  imports: [ReactiveFormsModule, DigitsOnlyDirective],
  template: `<input [formControl]="phone" appDigitsOnly>`,
})
class Host { phone = new FormControl('03-7800 1234'); }

describe('appDigitsOnly (phone fields)', () => {
  it('keeps digits only', () => {
    expect(digitsOnly('+60 12-345 6789')).toBe('60123456789');
    expect(digitsOnly('09999   000')).toBe('09999000');
    expect(digitsOnly('012ABC789')).toBe('012789');
  });

  it('cleans a value filled in by the app and a pasted one', () => {
    const f = TestBed.createComponent(Host);
    f.detectChanges();
    expect(f.componentInstance.phone.value).toBe('0378001234');
    f.componentInstance.phone.setValue('012 345 6789');
    expect(f.componentInstance.phone.value).toBe('0123456789');
  });

  it('refuses a letter or a space as it is typed, not a digit', () => {
    const f = TestBed.createComponent(Host);
    f.detectChanges();
    const input: HTMLInputElement = f.nativeElement.querySelector('input');
    const typed = (data: string) => {
      const e = new InputEvent('beforeinput', { data, inputType: 'insertText', cancelable: true });
      input.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect(typed('a')).toBe(true);
    expect(typed(' ')).toBe(true);
    expect(typed('5')).toBe(false);
    expect(typed('+60 3-7800 1234')).toBe(false);          // pasted: let in, then cleaned
  });
});
