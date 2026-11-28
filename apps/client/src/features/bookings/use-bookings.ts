import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, newIdempotencyKey, type StudentClient } from '@iris/api-client';
import type { ResourceState } from '../public-catalog/use-catalog-resource';
import { studentClient } from './api';

/** Load an authenticated student resource; `reload` refetches authoritative REST state. */
export function useStudentResource<T>(
  load: (client: StudentClient, signal: AbortSignal) => Promise<T>,
) {
  const [state, setState] = useState<ResourceState<T>>({ status: 'loading' });
  const [generation, setGeneration] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setState({ status: 'loading' });
    try {
      load(studentClient(), controller.signal).then(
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

  const reload = useCallback(() => setGeneration((value) => value + 1), []);
  return { state, reload };
}

/**
 * Run a student command with one idempotency key per user intent, so a retry after a
 * network failure cannot create a second booking or cancellation.
 */
export function useStudentCommand<T>(run: (client: StudentClient, key: string) => Promise<T>) {
  const key = useRef<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);

  const execute = useCallback(async (): Promise<T | null> => {
    key.current ??= newIdempotencyKey();
    setPending(true);
    setError(null);
    setErrorCode(null);
    try {
      const result = await run(studentClient(), key.current);
      key.current = null;
      return result;
    } catch (caught: unknown) {
      setError(caught instanceof Error ? caught.message : 'The request failed.');
      setErrorCode(caught instanceof ApiError ? (caught.code ?? null) : null);
      return null;
    } finally {
      setPending(false);
    }
  }, [run]);

  return { execute, pending, error, errorCode };
}
