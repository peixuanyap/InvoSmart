import { signingState } from './profile.component';

/** The digital signature switch is locked unless a usable certificate is there. */
describe('signingState', () => {
  const conn = (signing: any) => ({ signing } as any);
  it('is ready with a usable certificate', () => {
    expect(signingState(conn({ mode: 'auto', certificate: { configured: true, valid: true, problems: [] } })).ready).toBe(true);
  });
  it('is locked with no certificate, a bad one, or signing off on the server', () => {
    expect(signingState(conn({ mode: 'auto', certificate: { configured: false } })).reason).toMatch(/Upload your X\.509 certificate/);
    expect(signingState(conn({ mode: 'auto', certificate: { configured: true, valid: false } })).reason).toMatch(/expired/);
    expect(signingState(conn({ mode: 'auto', certificate: { configured: true, valid: true, problems: ['issued to another TIN'] } })).reason)
      .toMatch(/issued to another TIN/);
    expect(signingState(conn({ mode: 'off', certificate: { configured: true, valid: true } })).ready).toBe(false);
    expect(signingState(null).ready).toBe(false);
  });
});
