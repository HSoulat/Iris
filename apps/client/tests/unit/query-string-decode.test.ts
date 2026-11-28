// Regression test for GHSA-qr28-fpjm-wq7f / GHSA-vcc3-ghjq-m6fr: decode-uri-component < 0.5.1
// took quadratic time on a malformed percent-encoded string, and expo-router decodes URL query
// params through query-string@7. query-string 7 is patched (patches/query-string@7.1.3.patch) to
// work with the ESM-only fixed decoder; this checks both the fix and that the patch works.
import queryString from 'query-string';

const hex = (n: number) => n.toString(16).padStart(2, '0');

/** `a=` followed by many distinct percent-encoded runs and a trailing malformed `%zz`. */
function craftedQuery(runs: number): string {
  let value = '';
  for (let i = 0; i < runs; i++) {
    value += `%${hex(i & 0x7f)}%${hex((i >> 7) & 0x7f)}%${hex((i >> 14) & 0x7f)}x`;
  }
  return `a=${value}%zz`;
}

describe('query-string decoding (decode-uri-component fix)', () => {
  it('parses a crafted malformed query in bounded time', () => {
    const input = craftedQuery(20000);
    const started = Date.now();
    const parsed = queryString.parse(input);
    const elapsed = Date.now() - started;

    expect(typeof parsed.a).toBe('string');
    expect((parsed.a as string).endsWith('%zz')).toBe(true);
    // The vulnerable decoder needs many seconds for this input; the linear one a few ms.
    expect(elapsed).toBeLessThan(1000);
  });

  it('still decodes valid percent sequences', () => {
    expect(queryString.parse('name=Caf%C3%A9%20d%27%C3%A9t%C3%A9&emoji=%F0%9F%98%80')).toEqual({
      name: "Café d'été",
      emoji: '😀',
    });
  });

  it('decodes the valid part of a malformed value instead of throwing', () => {
    expect(queryString.parse('a=%C3%A9%zz%41')).toEqual({ a: 'é%zzA' });
  });

  it('decodes encoded keys', () => {
    expect(queryString.parse('caf%C3%A9=1')).toEqual({ café: '1' });
  });
});
