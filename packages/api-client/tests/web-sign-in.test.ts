import { describe, expect, it } from '@jest/globals';

import {
  ApiError,
  isReverificationRequired,
  responseNeedsReverification,
  webSignInUrl,
} from '../src';

// Feature 014: the start route address and the re-verification problems.
describe('webSignInUrl', () => {
  it('encodes the mode and the return path', () => {
    expect(webSignInUrl('https://iris.test', 'reauthenticate', '/account?tab=a&b=1')).toBe(
      'https://iris.test/api/v1/auth/sign-in?mode=reauthenticate&returnTo=%2Faccount%3Ftab%3Da%26b%3D1',
    );
  });

  it('keeps a base path without doubling slashes', () => {
    expect(webSignInUrl('https://iris.test/app/', 'sign-in', '/')).toBe(
      'https://iris.test/app/api/v1/auth/sign-in?mode=sign-in&returnTo=%2F',
    );
  });
});

describe('re-verification problems', () => {
  it('recognizes 403 recent MFA and 401 reauthentication only', () => {
    expect(
      isReverificationRequired(new ApiError('x', 403, { code: 'auth.recent_mfa_required' })),
    ).toBe(true);
    expect(
      isReverificationRequired(new ApiError('x', 401, { code: 'auth.reauthentication_required' })),
    ).toBe(true);
    expect(isReverificationRequired(new ApiError('x', 403, { code: 'other' }))).toBe(false);
    expect(
      isReverificationRequired(new ApiError('x', 401, { code: 'auth.recent_mfa_required' })),
    ).toBe(false);
    expect(isReverificationRequired(new Error('x'))).toBe(false);
  });

  it('reads a response without consuming it', async () => {
    const response = new Response(JSON.stringify({ code: 'auth.recent_mfa_required' }), {
      status: 403,
    });
    expect(await responseNeedsReverification(response)).toBe(true);
    expect(((await response.json()) as { code: string }).code).toBe('auth.recent_mfa_required');
    expect(await responseNeedsReverification(new Response('nope', { status: 403 }))).toBe(false);
    expect(await responseNeedsReverification(new Response(null, { status: 200 }))).toBe(false);
  });
});
