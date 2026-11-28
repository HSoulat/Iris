import { Platform } from 'react-native';

/**
 * API origin for REST and live-update calls. An explicit EXPO_PUBLIC_API_BASE_URL wins;
 * otherwise the web build uses the page's own origin (the ingress serves /api/v1 there),
 * so one web image works behind any host or port. Native builds must configure it.
 */
export function apiBaseUrl(): string | undefined {
  const configured = process.env.EXPO_PUBLIC_API_BASE_URL;
  if (configured) {
    return configured;
  }
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    return window.location.origin;
  }
  return undefined;
}

export const MISSING_API_BASE_URL = 'Set EXPO_PUBLIC_API_BASE_URL to the API server origin.';
