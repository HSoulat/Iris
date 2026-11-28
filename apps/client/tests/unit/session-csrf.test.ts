import { afterEach, beforeAll, describe, expect, it, jest } from '@jest/globals';
import { Platform } from 'react-native';

import { getWebCsrfToken, setWebCsrfToken, signOut } from '../../src/features/auth/session';

// Each GET /auth/csrf rotates the token, so concurrent callers must share one request, and
// sign-out retries once when its token was rotated elsewhere (found with feature 003).
const originalOS = Platform.OS;

beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://iris.test';
});

afterEach(() => {
  Object.defineProperty(Platform, 'OS', { configurable: true, get: () => originalOS });
  setWebCsrfToken(null);
  jest.restoreAllMocks();
});

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('web CSRF token', () => {
  it('shares one rotation between concurrent callers', async () => {
    let issued = 0;
    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => json({ csrfToken: `token-${++issued}` }));
    const [a, b] = await Promise.all([getWebCsrfToken(), getWebCsrfToken()]);
    expect(a).toBe('token-1');
    expect(b).toBe('token-1');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('retries sign-out once with a fresh token after a 403', async () => {
    Object.defineProperty(Platform, 'OS', { configurable: true, get: () => 'web' });
    setWebCsrfToken('stale');
    const calls: string[] = [];
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/auth/csrf')) {
        calls.push('csrf');
        return json({ csrfToken: 'fresh' });
      }
      const token = (init?.headers as Record<string, string>)['X-CSRF-Token'];
      calls.push(`delete:${token}`);
      return new Response(null, { status: token === 'fresh' ? 204 : 403 });
    });
    await signOut();
    expect(calls).toEqual(['delete:stale', 'csrf', 'delete:fresh']);
  });

  it('sends sign-out as a CSRF-protected DELETE to the web session and drops the token', async () => {
    Object.defineProperty(Platform, 'OS', { configurable: true, get: () => 'web' });
    setWebCsrfToken('tok');
    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => new Response(null, { status: 204 }));
    await signOut();
    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(String(url)).toBe('https://iris.test/api/v1/auth/web-session');
    expect(init.method).toBe('DELETE');
    expect((init.headers as Record<string, string>)['X-CSRF-Token']).toBe('tok');
    fetchMock.mockImplementation(async () => json({ csrfToken: 'next' }));
    expect(await getWebCsrfToken()).toBe('next');
  });
});
