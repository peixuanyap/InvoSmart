import { FormControl, FormGroup } from '@angular/forms';
import { checkPostcode, postcodeForCountry } from './postcodes';

describe('postcodes', () => {
  it('checks the format of the chosen country', () => {
    expect(checkPostcode('50480', 'MYS')).toBeNull();
    expect(checkPostcode('018956', 'SGP')).toBeNull();
    expect(checkPostcode('50480', 'SGP')).toMatch(/Singapore must be 6 digits/);
    expect(checkPostcode('SW1A 1AA', 'GBR')).toBeNull();
  });

  it('requires a postcode only for Malaysia', () => {
    expect(checkPostcode('', 'MYS')).toMatch(/required/);
    expect(checkPostcode('', 'SGP')).toBeNull();
  });

  it('refuses a Malaysian postcode below 01000', () => {
    expect(checkPostcode('00123', 'MYS')).toMatch(/start from 01000/);
  });

  it('the form validator follows the country control', () => {
    const form = new FormGroup({ country: new FormControl('MYS'), postcode: new FormControl('018956') });
    form.get('postcode')!.setValidators(postcodeForCountry('country'));
    form.get('postcode')!.updateValueAndValidity();
    expect(form.get('postcode')!.errors?.['lhdn']).toMatch(/5 digits/);
    form.get('country')!.setValue('SGP');
    form.get('postcode')!.updateValueAndValidity();
    expect(form.get('postcode')!.errors).toBeNull();
  });

  it('an optional shipping postcode is checked only when the section is shown', () => {
    const form = new FormGroup({
      showShipping: new FormControl(false),
      shippingCountry: new FormControl('SGP'),
      shippingPostcode: new FormControl('40000'),
    });
    const pc = form.get('shippingPostcode')!;
    pc.setValidators(postcodeForCountry('shippingCountry', { optional: true, activeWhen: 'showShipping' }));
    pc.updateValueAndValidity();
    expect(pc.errors).toBeNull();                       // section hidden
    form.get('showShipping')!.setValue(true);
    pc.updateValueAndValidity();
    expect(pc.errors?.['lhdn']).toMatch(/Singapore must be 6 digits/);
    pc.setValue('');
    form.get('shippingCountry')!.setValue('MYS');
    pc.updateValueAndValidity();
    expect(pc.errors).toBeNull();                       // blank is fine: the address is optional
  });
});
