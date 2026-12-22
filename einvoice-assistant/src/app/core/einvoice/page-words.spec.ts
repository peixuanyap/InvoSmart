import { wordsSpelling, type PageWord } from './page-words';

// Two blocks side by side, read as single lines (as a digital PDF gives them).
const W = (t: string, x: number, y: number): PageWord => [t, x, y, x + 8 * t.length, y + 12];
const words: PageWord[] = [
  W('Northbay', 40, 100), W('Facilities', 120, 100), W('Sdn.', 210, 100), W('Bhd.', 250, 100),
  W('Cedarfield', 430, 100), W('Retail', 520, 100), W('Sdn.', 580, 100), W('Bhd.', 620, 100),
  W('40300', 40, 130), W('Shah', 90, 130), W('Alam,', 130, 130), W('Selangor', 180, 130),
  W('40150', 430, 130), W('Shah', 480, 130), W('Alam,', 520, 130), W('Selangor', 570, 130),
];

describe('wordsSpelling', () => {
  it('finds a picked value where it is printed, ignoring case and punctuation', () => {
    expect(wordsSpelling(words, 'Cedarfield Retail Sdn Bhd')).toEqual([4, 5, 6, 7]);
    expect(wordsSpelling(words, 'NORTHBAY FACILITIES SDN. BHD.')).toEqual([0, 1, 2, 3]);
  });

  it("keeps an address's parts in the column its first part is in", () => {
    expect(wordsSpelling(words, '40150 Shah Alam, Selangor')).toEqual([12, 13, 14, 15]);
    expect(wordsSpelling(words, '40300 Shah Alam, Selangor')).toEqual([8, 9, 10, 11]);
  });

  it('gives nothing for a value not printed like this', () => {
    expect(wordsSpelling(words, 'Cedarfield Trading')).toEqual([]);
    expect(wordsSpelling(words, '')).toEqual([]);
    expect(wordsSpelling([], 'Cedarfield')).toEqual([]);
  });
});
