import { describe, expect, it } from '@jest/globals';

import {
  bestValueOfferId,
  perPracticeMinor,
} from '../../src/features/public-catalog/pass-offer-card';

const offer = (id: string, priceMinor: number, sessionCount: number) => ({
  id,
  priceMinor,
  sessionCount,
});

describe('perPracticeMinor', () => {
  it('rounds the price divided by the session count', () => {
    expect(perPracticeMinor(offer('a', 10000, 10))).toBe(1000);
    expect(perPracticeMinor(offer('a', 10000, 3))).toBe(3333);
    expect(perPracticeMinor(offer('a', 20000, 3))).toBe(6667);
  });

  it('is undefined when the session count is 0', () => {
    expect(perPracticeMinor(offer('a', 10000, 0))).toBeUndefined();
  });
});

describe('bestValueOfferId', () => {
  it('picks the lowest per-practice price', () => {
    expect(
      bestValueOfferId([offer('a', 2000, 1), offer('b', 10000, 10), offer('c', 10500, 10)]),
    ).toBe('b');
  });

  it('breaks ties with the higher session count, then the lower id', () => {
    expect(bestValueOfferId([offer('a', 5000, 5), offer('b', 10000, 10)])).toBe('b');
    expect(bestValueOfferId([offer('z', 1000, 1), offer('y', 1000, 1)])).toBe('y');
  });

  it('ignores offers with no sessions', () => {
    expect(bestValueOfferId([offer('a', 100, 0), offer('b', 2000, 2), offer('c', 3000, 2)])).toBe(
      'b',
    );
  });

  it('is undefined with fewer than 2 offers', () => {
    expect(bestValueOfferId([])).toBeUndefined();
    expect(bestValueOfferId([offer('a', 1000, 1)])).toBeUndefined();
    expect(bestValueOfferId([offer('a', 1000, 1), offer('b', 1000, 0)])).toBeUndefined();
  });
});
