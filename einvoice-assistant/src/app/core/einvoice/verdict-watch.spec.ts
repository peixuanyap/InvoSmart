import { VerdictWatch, awaitingVerdict } from './verdict-watch';

describe('VerdictWatch', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('waits for a verdict only while the document is submitted', () => {
    expect(awaitingVerdict('submitted')).toBe(true);
    for (const s of ['draft', 'pending', 'approved', 'validated', 'rejected', 'cancelled', null, undefined]) {
      expect(awaitingVerdict(s)).toBe(false);
    }
  });

  it('re-checks every 30 seconds while LHDN is validating', () => {
    const recheck = vi.fn();
    const w = new VerdictWatch(recheck);
    w.update('submitted');
    vi.advanceTimersByTime(29_000);
    expect(recheck).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    expect(recheck).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_000);
    expect(recheck).toHaveBeenCalledTimes(3);
    w.stop();
  });

  it('starts one timer however often the page reloads', () => {
    const recheck = vi.fn();
    const w = new VerdictWatch(recheck);
    w.update('submitted');
    w.update('submitted');
    vi.advanceTimersByTime(30_000);
    expect(recheck).toHaveBeenCalledTimes(1);
    w.stop();
  });

  it('stops once the verdict is in, and on stop()', () => {
    const recheck = vi.fn();
    const w = new VerdictWatch(recheck);
    w.update('submitted');
    expect(w.running).toBe(true);
    w.update('validated');
    expect(w.running).toBe(false);
    vi.advanceTimersByTime(120_000);
    expect(recheck).not.toHaveBeenCalled();
    w.update('submitted');
    w.stop();
    expect(w.running).toBe(false);
  });

  it('never starts for a document that is not waiting', () => {
    const recheck = vi.fn();
    const w = new VerdictWatch(recheck);
    w.update('approved');
    vi.advanceTimersByTime(120_000);
    expect(recheck).not.toHaveBeenCalled();
  });
});
