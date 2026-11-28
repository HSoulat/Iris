/** Parse a decimal price typed by the owner into minor units, rejecting invalid input. */
export function parsePriceMinor(value: string): number | null {
  if (!/^\d+(?:[.,]\d{1,2})?$/.test(value.trim())) {
    return null;
  }
  return Math.round(Number(value.trim().replace(',', '.')) * 100);
}

/** Parse a percentage such as 15 or 12.5 into basis points (1–10000), or null. */
export function parsePercentBasisPoints(value: string): number | null {
  if (!/^\d+(?:[.,]\d{1,2})?$/.test(value.trim())) {
    return null;
  }
  const basisPoints = Math.round(Number(value.trim().replace(',', '.')) * 100);
  return basisPoints >= 1 && basisPoints <= 10000 ? basisPoints : null;
}

/** A YYYY-MM-DD date typed by the owner, as the end of that day in UTC; null when invalid. */
export function parseEndDate(value: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) {
    return null;
  }
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (date.getUTCDate() !== Number(match[3])) {
    return null;
  }
  date.setUTCHours(23, 59, 59);
  return date.toISOString();
}

/**
 * Validate a voucher's total and per-student use limits typed by the owner (FR-012):
 * whole numbers of at least 1, per-student never above the total. Returns a message on error.
 */
export function parseUseLimits(
  total: string,
  perStudent: string,
): { redemptionLimit: number; perStudentLimit: number } | { error: string } {
  const redemptionLimit = Number(total);
  const perStudentLimit = Number(perStudent);
  if (!Number.isInteger(redemptionLimit) || redemptionLimit < 1) {
    return { error: 'The total number of uses must be a whole number of at least 1.' };
  }
  if (!Number.isInteger(perStudentLimit) || perStudentLimit < 1) {
    return { error: 'Uses per student must be a whole number of at least 1.' };
  }
  if (perStudentLimit > redemptionLimit) {
    return { error: 'Uses per student cannot be more than the total number of uses.' };
  }
  return { redemptionLimit, perStudentLimit };
}
