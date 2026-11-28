import { describe, expect, it } from '@jest/globals';

import { base32Decode, totpFromKey } from '../e2e/support/totp';

// RFC 6238 appendix B, SHA1 key "12345678901234567890", T = 59 s: 94287082 (8 digits).
const KEY = Buffer.from('12345678901234567890');

describe('totp', () => {
  it('matches the RFC 6238 vector', () => {
    expect(totpFromKey(KEY, 59, 8)).toBe('94287082');
    expect(totpFromKey(KEY, 59)).toBe('287082');
    expect(totpFromKey(KEY, 1111111109)).toBe('081804');
  });
  it('decodes Base32', () => {
    expect(base32Decode('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ').toString()).toBe(KEY.toString());
  });
});
