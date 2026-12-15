import { canViewInBrowser, fileKind, fileSize } from './attachment-view';

/** Which attached files open in the browser, and how the list names them. */
describe('attachment-view', () => {
  it('opens PDFs and images, downloads the rest', () => {
    expect(canViewInBrowser('application/pdf')).toBe(true);
    expect(canViewInBrowser('image/jpeg')).toBe(true);
    expect(canViewInBrowser('image/png')).toBe(true);
    expect(canViewInBrowser('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')).toBe(false);
    expect(canViewInBrowser(null)).toBe(false);
  });
  it('names the kind of file in plain words', () => {
    expect(fileKind('application/pdf')).toBe('PDF');
    expect(fileKind('image/jpeg')).toBe('JPEG image');
    expect(fileKind('', 'prices.xlsx')).toBe('Excel sheet');
  });
  it('gives sizes in B, KB and MB', () => {
    expect(fileSize(512)).toBe('512 B');
    expect(fileSize(52_000)).toBe('50.8 KB');
    expect(fileSize(3 * 1048576)).toBe('3.0 MB');
  });
});
