import { lhdnMessage, type LhdnStatus } from './lhdn-status.service';

const s = (over: Partial<LhdnStatus> = {}): LhdnStatus => ({
  state: 'missing', environment: 'sandbox', savedForEnvironment: null,
  isOwner: false, ownerName: 'Aisyah Tan', where: 'Settings → Profile → MyInvois API', ...over,
});

describe('MyInvois connection reminder', () => {
  it('says nothing when connected or not known yet', () => {
    expect(lhdnMessage(null)).toBe('');
    expect(lhdnMessage(s({ state: 'connected' }))).toBe('');
  });

  it('tells the owner where to connect', () => {
    const m = lhdnMessage(s({ isOwner: true }), 'save a client');
    expect(m).toContain('Connect your company to MyInvois to save a client');
    expect(m).toContain('Settings → Profile → MyInvois API');
  });

  it('tells everyone else to ask the owner, by name', () => {
    const m = lhdnMessage(s(), 'save a client');
    expect(m).toContain('cannot save a client');
    expect(m).toContain('Ask the owner, Aisyah Tan,');
    expect(m).not.toContain('MyInvois API');
  });

  it('explains refused credentials and credentials saved for the other environment', () => {
    expect(lhdnMessage(s({ state: 'refused', isOwner: true }))).toContain('refused the saved Client ID and Secret');
    expect(lhdnMessage(s({ isOwner: true, savedForEnvironment: 'production' }))).toContain('saved are for production');
  });
});
