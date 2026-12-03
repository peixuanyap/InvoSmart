// frontend/src/app/core/einvoice/quantity.ts
// A line's quantity as people write it: "12 kg", "2", "1.5 h".
// Quantities are stored with 4 decimals (12.0000); the trailing zeros are
// noise. C62 ("one", LHDN's code for a plain count) adds nothing, so it is left out.

export const formatQuantity = (quantity: string | number | null | undefined, unitLabel = ''): string => {
  if (quantity === null || quantity === undefined || quantity === '') return '—';
  const n = Number(quantity);
  const q = Number.isFinite(n) ? n.toLocaleString('en-MY', { maximumFractionDigits: 4 }) : String(quantity);
  return unitLabel ? `${q} ${unitLabel}` : q;
};

/** The unit to print after a quantity, or '' for C62 / no unit. */
export const unitSuffix = (unitCode: string | null | undefined, label: (code: string) => string): string =>
  !unitCode || unitCode === 'C62' ? '' : label(unitCode);
