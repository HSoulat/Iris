import * as AuthSession from 'expo-auth-session';
import * as SecureStore from 'expo-secure-store';
import { useCallback, useEffect, useState } from 'react';
import { Platform } from 'react-native';
import type { StudentAuth } from '@iris/api-client';
import { apiBaseUrl } from '../../config/api-base-url';

const ACCESS_TOKEN_KEY = 'iris.accessToken';
const EXPIRES_AT_KEY = 'iris.accessTokenExpiresAt';
const REFRESH_TOKEN_KEY = 'iris.refreshToken';

const issuer = process.env.EXPO_PUBLIC_OIDC_ISSUER;
const clientId = process.env.EXPO_PUBLIC_OIDC_NATIVE_CLIENT_ID;
const audience = process.env.EXPO_PUBLIC_OIDC_API_AUDIENCE;

let csrfToken: string | null = null;

/**
 * Request authentication for the current platform. Native clients use the OIDC access token
 * held in OS secure storage; browsers use the identity HttpOnly session cookie plus CSRF.
 */
export function studentAuth(): StudentAuth {
  if (Platform.OS === 'web') {
    return { kind: 'cookie', getCsrfToken: getWebCsrfToken, refreshCsrfToken };
  }
  return { kind: 'bearer', getAccessToken: getNativeAccessToken };
}

export function signInConfigured(): boolean {
  return Platform.OS !== 'web' && Boolean(issuer && clientId);
}

async function getNativeAccessToken(): Promise<string | null> {
  const [token, expiresAt] = await Promise.all([
    SecureStore.getItemAsync(ACCESS_TOKEN_KEY),
    SecureStore.getItemAsync(EXPIRES_AT_KEY),
  ]);
  if (!token || (expiresAt && Number(expiresAt) <= Date.now())) {
    return null;
  }
  return token;
}

/** Keep the CSRF token returned by the test sign-in (feature 003), so no extra round trip. */
export function setWebCsrfToken(token: string | null): void {
  csrfToken = token;
}

let csrfPending: Promise<string | null> | null = null;

/**
 * The browser session's CSRF token, fetched once and then reused. Each `GET /auth/csrf`
 * rotates the token, so concurrent callers share one request instead of invalidating each
 * other's token.
 */
export async function getWebCsrfToken(): Promise<string | null> {
  if (csrfToken) {
    return csrfToken;
  }
  csrfPending ??= (async () => {
    const baseUrl = apiBaseUrl();
    if (!baseUrl) {
      return null;
    }
    const response = await fetch(new URL('/api/v1/auth/csrf', baseUrl), { credentials: 'include' });
    if (!response.ok) {
      return null;
    }
    csrfToken = ((await response.json()) as { csrfToken: string }).csrfToken;
    return csrfToken;
  })().finally(() => {
    csrfPending = null;
  });
  return csrfPending;
}

/** A new CSRF token after another tab rotated ours (the cached one is dropped first). */
async function refreshCsrfToken(): Promise<string | null> {
  csrfToken = null;
  return getWebCsrfToken();
}

/** End the session: the browser session cookie on web (CSRF-protected), stored tokens on native. */
export async function signOut(): Promise<void> {
  if (Platform.OS === 'web') {
    const baseUrl = apiBaseUrl();
    if (baseUrl) {
      const end = async () =>
        fetch(new URL('/api/v1/auth/web-session', baseUrl), {
          method: 'DELETE',
          credentials: 'include',
          headers: await getWebCsrfToken()
            .catch(() => null)
            .then((csrf): Record<string, string> => (csrf ? { 'X-CSRF-Token': csrf } : {})),
        });
      try {
        // A stale CSRF token (rotated elsewhere) is refused once; retry with a fresh one.
        if ((await end()).status === 403) {
          csrfToken = null;
          await end();
        }
      } catch (error) {
        console.warn('[iris] sign-out request failed', error);
      }
    }
    csrfToken = null;
    return;
  }
  csrfToken = null;
  await Promise.all([
    SecureStore.deleteItemAsync(ACCESS_TOKEN_KEY),
    SecureStore.deleteItemAsync(EXPIRES_AT_KEY),
    SecureStore.deleteItemAsync(REFRESH_TOKEN_KEY),
  ]);
}

/**
 * Native OIDC authorization-code sign-in with PKCE; `prompt: 'create'` opens registration.
 * `reauthenticate` forces a fresh login (`prompt=login`, `max_age=0`; feature 011, R6) so the
 * token's `auth_time` is recent enough for sensitive changes such as the email address.
 */
export function useNativeSignIn(mode: 'sign-in' | 'register' | 'reauthenticate') {
  const discovery = AuthSession.useAutoDiscovery(issuer ?? '');
  const [error, setError] = useState<string | null>(null);
  const [signedIn, setSignedIn] = useState(false);
  const [request, response, promptAsync] = AuthSession.useAuthRequest(
    {
      clientId: clientId ?? '',
      redirectUri: AuthSession.makeRedirectUri({ scheme: 'iris', path: 'auth/callback' }),
      scopes: ['openid', 'profile', 'email', 'offline_access'],
      usePKCE: true,
      extraParams: {
        ...(audience ? { audience } : {}),
        ...(mode === 'register' ? { prompt: 'create' } : {}),
        ...(mode === 'reauthenticate' ? { prompt: 'login', max_age: '0' } : {}),
      },
    },
    discovery,
  );

  useEffect(() => {
    if (response?.type !== 'success' || !discovery || !request?.codeVerifier) {
      if (response?.type === 'error') {
        setError(response.error?.message ?? 'Sign-in failed.');
      }
      return;
    }
    AuthSession.exchangeCodeAsync(
      {
        clientId: clientId ?? '',
        code: response.params.code,
        redirectUri: request.redirectUri,
        extraParams: { code_verifier: request.codeVerifier },
      },
      discovery,
    )
      .then(async (tokens) => {
        const expiresAt = Date.now() + (tokens.expiresIn ?? 300) * 1000;
        await SecureStore.setItemAsync(ACCESS_TOKEN_KEY, tokens.accessToken);
        await SecureStore.setItemAsync(EXPIRES_AT_KEY, String(expiresAt));
        if (tokens.refreshToken) {
          await SecureStore.setItemAsync(REFRESH_TOKEN_KEY, tokens.refreshToken);
        }
        setSignedIn(true);
      })
      .catch(() => setError('Sign-in could not be completed.'));
  }, [discovery, request, response]);

  const start = useCallback(() => {
    setError(null);
    void promptAsync();
  }, [promptAsync]);

  return { ready: Boolean(request && discovery), start, error, signedIn };
}
