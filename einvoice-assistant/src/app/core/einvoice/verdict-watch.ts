/**
 * Keeps an open document page up to date while LHDN is still validating it.
 *
 * Submit to LHDN waits at most about 25 seconds for the verdict (SUBMIT_WAIT on
 * the server). A document LHDN has not decided on by then is saved as
 * "submitted", and the server's background check collects the verdict every
 * 2 minutes. While such a document is open, the page asks the server for it
 * again every 30 seconds, so Validated or Rejected appears without a reload.
 * The check stops as soon as the status changes, and skips a hidden tab.
 */
export const VERDICT_RECHECK_MS = 30_000;

/** Statuses that mean "sent to LHDN, verdict not in yet". */
export const awaitingVerdict = (status: string | null | undefined): boolean => status === 'submitted';

export class VerdictWatch {
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly recheck: () => void,
    private readonly everyMs = VERDICT_RECHECK_MS,
  ) {}

  /** Call after every load of the document with its current status. */
  update(status: string | null | undefined): void {
    if (!awaitingVerdict(status)) {
      this.stop();
      return;
    }
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      this.recheck();
    }, this.everyMs);
  }

  get running(): boolean {
    return this.timer !== null;
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
