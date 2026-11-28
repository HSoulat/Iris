import { safeReturnTo } from '../../src/features/auth/return-to';

describe('safeReturnTo (FR-015)', () => {
  it.each([
    ['/classes/abc', '/classes/abc'],
    ['/schedule?level=x&time=evening', '/schedule?level=x&time=evening'],
  ])('keeps same-origin path %s', (value, expected) => {
    expect(safeReturnTo(value)).toBe(expected);
  });

  it.each(['https://evil.example/', '//evil.example', '/\\evil', 'javascript:alert(1)', '', undefined, 42, 'classes'])(
    'falls back to / for %p',
    (value) => {
      expect(safeReturnTo(value)).toBe('/');
    },
  );
});
