/**
 * Opening an attached file from a document page. PDFs and images open in a
 * new tab; anything else (an Excel sheet) is downloaded under its own name.
 */
export const canViewInBrowser = (mime?: string | null) =>
  /^(application\/pdf|image\/(png|jpe?g))$/i.test(mime || '');

/** "PDF", "JPEG image", "Excel sheet": what the file is, for the list. */
export const fileKind = (mime?: string | null, name?: string | null): string => {
  const m = (mime || '').toLowerCase();
  if (m === 'application/pdf') return 'PDF';
  if (m === 'image/jpeg' || m === 'image/jpg') return 'JPEG image';
  if (m === 'image/png') return 'PNG image';
  if (m.includes('spreadsheet') || /\.xlsx$/i.test(name || '')) return 'Excel sheet';
  return 'File';
};

export const fileSize = (b: number): string =>
  b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : b > 1024 ? `${(b / 1024).toFixed(1)} KB` : `${b} B`;

/**
 * Shows a fetched file. `tab` is a window opened in the click itself (a tab
 * opened after the request returns would be blocked as a pop-up).
 */
export const showFile = (blob: Blob, fileName: string, tab: Window | null) => {
  const url = URL.createObjectURL(blob);
  if (tab) {
    tab.location.href = url;
  } else {
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
  }
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
};

/** "receipt.pdf" → "receipt (1).pdf" (or (2)…) when the name is already taken. */
export const uniqueFileName = (name: string, taken: string[]): string => {
  const used = new Set(taken.map((t) => t.toLowerCase()));
  if (!used.has(name.toLowerCase())) return name;
  const dot = name.lastIndexOf('.');
  const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  for (let n = 1; ; n++) {
    const candidate = `${base} (${n})${ext}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
};
