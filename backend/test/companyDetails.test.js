// Company registration: required fields (spaces count as empty) and LHDN formats,
// checked by the backend whatever the form did.  Run: npm test
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { checkCompanyDetails } from '../src/controllers/authController.js';
import pool from '../src/config/db.js';
import { after } from 'node:test';

after(() => pool.end());

const ok = {
  companyName: 'Kedai Contoh Sdn Bhd', tin: 'C25845632020', reg_type: 'BRN', reg_no: '202001234567',
  phone: '+60 3-1234 5678', email: 'info@contoh.com.my', add_line1: 'No. 1, Jalan Contoh',
  city: 'Kuala Lumpur', state: '14', postcode: '50480', sst: 'W10-1808-32000001', sst_registered: true,
};

describe('company details on registration', () => {
  test('a complete, well-formed company passes', () => {
    assert.equal(checkCompanyDetails(ok), null);
    assert.equal(checkCompanyDetails({ ...ok, sst: '', sst_registered: false }), null);
  });

  test('a field of only spaces counts as missing', () => {
    assert.equal(checkCompanyDetails({ ...ok, phone: '   ' }), 'Company phone is required');
    assert.equal(checkCompanyDetails({ ...ok, city: ' ' }), 'City is required');
    assert.equal(checkCompanyDetails({ ...ok, companyName: '  ' }), 'Company name is required');
  });

  test('each format is checked', () => {
    assert.match(checkCompanyDetails({ ...ok, phone: '12ab345678' }), /must not contain letters/);
    assert.match(checkCompanyDetails({ ...ok, phone: '123' }), /8–20/);
    assert.match(checkCompanyDetails({ ...ok, tin: 'X123' }), /valid prefix/);
    assert.match(checkCompanyDetails({ ...ok, tin: 'C25845632021' }), /end with 0/);
    assert.match(checkCompanyDetails({ ...ok, reg_no: 'abc' }), /12 digits/);
    assert.match(checkCompanyDetails({ ...ok, reg_type: 'NRIC', reg_no: '202001234567' }), /date of birth|12 digits/);
    assert.match(checkCompanyDetails({ ...ok, email: 'info@contoh' }), /valid email/);
    assert.match(checkCompanyDetails({ ...ok, postcode: '5048' }), /5 digits/);
    assert.match(checkCompanyDetails({ ...ok, state: '99' }), /state/);
    assert.match(checkCompanyDetails({ ...ok, sst: 'W10' }), /SST number/);
    assert.match(checkCompanyDetails({ ...ok, reg_type: 'NA' }), /valid ID type/);
  });
});
