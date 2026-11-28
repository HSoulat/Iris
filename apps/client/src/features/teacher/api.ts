import { useCallback, useEffect, useState } from 'react';
import {
  createAdminClient,
  createFinanceClient,
  createTeacherClient,
  type AdminClient,
  type FinanceClient,
  type TeacherClient,
} from '@iris/api-client';
import { refreshSession } from '../auth/current-user';
import { onReverificationRequired } from '../auth/reverify-gate';
import { studentAuth } from '../auth/session';
import type { ResourceState } from '../public-catalog/use-catalog-resource';
import { apiBaseUrl, MISSING_API_BASE_URL } from '../../config/api-base-url';
import { onAgreementRequired } from '../privacy/agreement-gate';

/**
 * Wrap a fetcher so a 401 asks the session to re-check itself. A professor whose access was
 * revoked mid-session gets 401 on their next action; the refreshed session then shows them
 * "access has ended" and signs them out (feature 002, T115).
 */
export function onUnauthorized(fetcher: typeof fetch, notify: () => void): typeof fetch {
  return async (input, init) => {
    const response = await fetcher(input, init);
    if (response.status === 401) notify();
    return response;
  };
}

/** The API origin and the signed-in fetcher shared by every teacher-side client. */
export function teacherTransport(): { baseUrl: string; fetcher: typeof fetch } {
  const baseUrl = apiBaseUrl();
  if (!baseUrl) {
    throw new Error(MISSING_API_BASE_URL);
  }
  return {
    baseUrl,
    // A recent-MFA refusal opens the "Confirm it's you" dialog (feature 014).
    fetcher: onAgreementRequired(
      onReverificationRequired(onUnauthorized(fetch, () => void refreshSession())),
    ),
  };
}

/** Same session as students; the server decides what owner/professor roles may do. */
export function teacherClient(): TeacherClient {
  const { baseUrl, fetcher } = teacherTransport();
  return createTeacherClient(baseUrl, studentAuth(), fetcher);
}

/** Overview figures and attention lists (feature 002, FR-025, FR-026). */
export function adminClient(): AdminClient {
  const { baseUrl, fetcher } = teacherTransport();
  return createAdminClient(baseUrl, studentAuth(), fetcher);
}

/** Owner-only finance figures (feature 002, FR-032). */
export function financeClient(): FinanceClient {
  const { baseUrl, fetcher } = teacherTransport();
  return createFinanceClient(baseUrl, studentAuth(), fetcher);
}

export function useTeacherResource<T>(
  load: (client: TeacherClient, signal: AbortSignal) => Promise<T>,
) {
  const [state, setState] = useState<ResourceState<T>>({ status: 'loading' });
  const [generation, setGeneration] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setState({ status: 'loading' });
    try {
      load(teacherClient(), controller.signal).then(
        (data) => !controller.signal.aborted && setState({ status: 'success', data }),
        (error: unknown) =>
          !controller.signal.aborted &&
          setState({
            status: 'error',
            message: error instanceof Error ? error.message : 'The API request failed.',
            error,
          }),
      );
    } catch (error: unknown) {
      setState({
        status: 'error',
        message: error instanceof Error ? error.message : 'The API request failed.',
        error,
      });
    }
    return () => controller.abort();
  }, [load, generation]);

  return { state, reload: useCallback(() => setGeneration((value) => value + 1), []) };
}

/**
 * Run an admin command and surface the server's problem detail on failure. `onError` also gets
 * the thrown error as its second argument, so a caller can read `ApiError.code`.
 */
export async function runTeacherCommand<T>(
  command: (client: TeacherClient) => Promise<T>,
  onError: (message: string, error?: unknown) => void,
): Promise<T | null> {
  try {
    return await command(teacherClient());
  } catch (error: unknown) {
    onError(error instanceof Error ? error.message : 'The request failed.', error);
    return null;
  }
}
