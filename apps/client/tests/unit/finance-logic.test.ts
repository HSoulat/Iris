import { describe, expect, it } from '@jest/globals';

import {
  basisPointsToPercentText,
  parseSignedAmount,
  percentTextToBasisPoints,
  reportFileName,
} from '../../src/features/finance/logic';

// Feature 002 (T092): VAT rate shown as a percentage but stored as basis points (FR-053), and a
// signed adjustment amount typed in major units but sent in minor units (FR-067).
describe('VAT rate conversion', () => {
  it('shows basis points as a percentage', () => {
    expect(basisPointsToPercentText(2000)).toBe('20');
    expect(basisPointsToPercentText(550)).toBe('5.5');
    expect(basisPointsToPercentText(null)).toBe('');
  });

  it.each([
    ['20', 2000],
    ['5,5', 550],
    ['5.50', 550],
    ['0', 0],
    ['0.01', 1],
    ['100', 10000],
  ])('reads %s as %i basis points', (text, bp) => {
    expect(percentTextToBasisPoints(text)).toBe(bp);
  });

  it.each(['', 'abc', '-1', '100.01', '5.555', '1e2'])('refuses %p', (text) => {
    expect(percentTextToBasisPoints(text)).toBeNull();
  });
});

describe('signed adjustment amount', () => {
  it.each([
    ['12,50', 2, 1250],
    ['-12.5', 2, -1250],
    ['+3', 2, 300],
    ['−10', 2, -1000],
    ['500', 0, 500],
    ['-0.001', 3, -1],
  ])('reads %s with %i digits as %i', (text, digits, minor) => {
    expect(parseSignedAmount(text, digits)).toBe(minor);
  });

  it.each(['', '0', '0,00', '-0', 'abc', '1.234', '1,2,3', '--1'])('refuses %p', (text) => {
    expect(parseSignedAmount(text, 2)).toBeNull();
  });
});

describe('report file name', () => {
  it('names the period and format', () => {
    expect(reportFileName('2026-10-01', '2026-10-31', 'csv')).toBe(
      'iris-finance-2026-10-01-2026-10-31.csv',
    );
  });
});
