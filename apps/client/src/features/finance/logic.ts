/**
 * Pure helpers for the finance screens (feature 002, T092): the VAT rate is typed as a
 * percentage but stored as basis points (FR-053), and an adjustment amount is typed in major
 * units but sent in minor units (FR-067).
 */

/** 2000 -> "20", 550 -> "5.5"; empty when there is no rate (exempt). */
export function basisPointsToPercentText(rateBp: number | null | undefined): string {
  if (rateBp === null || rateBp === undefined) return '';
  return String(rateBp / 100);
}

/** "5,5" or "5.50" -> 550. Null when empty, not a number, negative, over 100 %, or finer than 0.01 %. */
export function percentTextToBasisPoints(text: string): number | null {
  const match = /^(\d{1,3})(?:[.,](\d{1,2}))?$/.exec(text.trim());
  if (!match) return null;
  const bp = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return bp > 10000 ? null : bp;
}

/**
 * A signed amount in major units ("-12,50") -> minor units (-1250). Null when it is empty, not
 * a number, has more decimals than the currency, or is zero (an adjustment is never 0).
 */
export function parseSignedAmount(text: string, fractionDigits: number): number | null {
  const match = /^([+\-−]?)(\d+)(?:[.,](\d+))?$/.exec(text.trim());
  if (!match) return null;
  const [, sign, whole, fraction = ''] = match;
  if (fraction.length > fractionDigits) return null;
  const minor =
    Number(whole) * 10 ** fractionDigits + Number(fraction.padEnd(fractionDigits, '0') || 0);
  if (minor === 0 || !Number.isSafeInteger(minor)) return null;
  return sign === '-' || sign === '−' ? -minor : minor;
}

/** Fraction digits of a currency, from the platform's currency table (EUR 2, JPY 0). */
export function currencyFractionDigits(currency: string): number {
  try {
    return (
      new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
        .maximumFractionDigits ?? 2
    );
  } catch {
    return 2;
  }
}

export function reportFileName(fromDate: string, toDate: string, format: 'csv' | 'pdf'): string {
  return `iris-finance-${fromDate}-${toDate}.${format}`;
}
