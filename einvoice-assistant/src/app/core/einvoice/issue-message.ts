/**
 * The server sums up problems in one sentence ("4 issues must be fixed before
 * it can be approved. …: A; B; C; and 1 more.") and also sends them as a list.
 * Where the list is shown, only the lead-in is kept, so nothing is said twice.
 */
export const leadInOnly = (message: string | null | undefined, listed: number): string => {
  const m = String(message ?? '');
  if (!listed) return m;
  const match = m.match(/^(\d+ (?:issues?|problems?)\b[^:]*):\s/);
  return match ? `${match[1]}:` : m;
};
