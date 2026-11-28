import { describe, expect, it } from '@jest/globals';

import {
  parseEndDate,
  parsePercentBasisPoints,
} from '../../src/features/commerce/offer-management';

// FR-012: owner voucher input is converted to the API's minor units and basis points.
describe('parsePercentBasisPoints', () => {
  it('converts whole and decimal percentages', () => {
    expect(parsePercentBasisPoints('15')).toBe(1500);
    expect(parsePercentBasisPoints('12,5')).toBe(1250);
    expect(parsePercentBasisPoints('100')).toBe(10000);
  });

  it('rejects zero, more than 100%, and text', () => {
    expect(parsePercentBasisPoints('0')).toBeNull();
    expect(parsePercentBasisPoints('100.01')).toBeNull();
    expect(parsePercentBasisPoints('ten')).toBeNull();
  });
});

describe('parseEndDate', () => {
  it('ends on the last second of the given UTC day', () => {
    expect(parseEndDate('2026-12-31')).toBe('2026-12-31T23:59:59.000Z');
  });

  it('rejects impossible or malformed dates', () => {
    expect(parseEndDate('2026-02-30')).toBeNull();
    expect(parseEndDate('31/12/2026')).toBeNull();
  });
});
