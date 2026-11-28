import { parseAlpha, parseRgb } from '../e2e/support/colour';

describe('e2e colour parser', () => {
  it('keeps rgb and rgba support', () => {
    expect(parseRgb('rgb(1, 2, 3)')).toEqual([1, 2, 3]);
    expect(parseAlpha('rgba(1, 2, 3, 0.9)')).toBe(0.9);
    expect(parseAlpha('rgb(1, 2, 3)')).toBe(1);
  });

  it('converts oklab to sRGB', () => {
    expect(parseRgb('oklab(1 0 0)')).toEqual([255, 255, 255]);
    expect(parseRgb('oklab(0 0 0 / 0.5)')).toEqual([0, 0, 0]);
    expect(parseAlpha('oklab(0.5 0 0 / 0.9)')).toBe(0.9);
    expect(parseRgb('oklab(62.8% 0.22486 0.12585)')).toEqual([255, 0, 0]);
  });

  it('converts oklch to sRGB', () => {
    expect(parseRgb('oklch(1 0 0)')).toEqual([255, 255, 255]);
    expect(parseRgb('oklch(0.628 0.2577 29.23)')).toEqual([255, 0, 0]);
    expect(parseAlpha('oklch(50% 0.1 120 / 50%)')).toBe(0.5);
  });

  it('rejects other formats', () => {
    expect(() => parseRgb('hsl(0 0% 0%)')).toThrow('Not an rgb colour');
  });
});
