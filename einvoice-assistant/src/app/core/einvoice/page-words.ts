/** A page word from the ai-service: [text, x0, y0, x1, y1]. */
export type PageWord = [string, number, number, number, number] | (string | number)[];

const flat = (t: unknown) => String(t ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * The ids of the page words that spell `value`: each comma-separated part
 * ("38", "Jalan Contoh 12", "Selangor") as a run of consecutive words, the
 * parts in reading order and in the column the first part is in (two blocks
 * printed side by side can both end in "Selangor"). Punctuation and case are
 * ignored. [] when the value is not printed like this.
 *
 * Used to box a value the user picked from "Also read" or typed: it is shown
 * where IT is printed, not where the first reading was.
 */
export const wordsSpelling = (words: PageWord[], value: string | null | undefined): number[] => {
  const parts = String(value ?? '').split(/,\s*/).map(flat).filter(Boolean);
  if (!parts.length || !words.length) return [];
  const runAt = (i: number, target: string): number[] | null => {
    let got = '';
    const ids: number[] = [];
    for (let j = i; j < words.length; j++) {
      const t = flat(words[j][0]);
      if (!t) { if (ids.length) continue; return null; }      // a lone "-" or "|" inside the run
      if (!target.startsWith(got + t)) return null;
      got += t;
      ids.push(j);
      if (got === target) return ids;
    }
    return null;
  };
  for (let i = 0; i < words.length; i++) {
    const first = runAt(i, parts[0]);
    if (!first) continue;
    const w0 = words[first[0]];
    const left = Number(w0[1]) - 2 * (Number(w0[4]) - Number(w0[2]));
    const ids = [...first];
    let from = first[first.length - 1] + 1;
    let ok = true;
    for (const part of parts.slice(1)) {
      let hit: number[] | null = null;
      for (let k = from; k < Math.min(words.length, from + 80) && !hit; k++) {
        if (Number(words[k][1]) >= left) hit = runAt(k, part);
      }
      if (!hit) { ok = false; break; }
      ids.push(...hit);
      from = hit[hit.length - 1] + 1;
    }
    if (ok) return ids;
  }
  return [];
};
