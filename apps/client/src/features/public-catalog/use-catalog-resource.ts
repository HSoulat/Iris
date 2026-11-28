import { useCallback, useEffect, useRef, useState, type DependencyList } from 'react';
import { createPublicCatalogClient, type PublicCatalogClient } from '@iris/api-client';
import { apiBaseUrl, MISSING_API_BASE_URL } from '../../config/api-base-url';

export type ResourceState<T> =
  | { status: 'loading' }
  | { status: 'error'; message: string; error: unknown }
  | { status: 'success'; data: T };

type ResourceLoader<T> = (client: PublicCatalogClient, signal: AbortSignal) => Promise<T>;

/** The public catalog client for the configured API origin, or null when it is missing. */
export function publicCatalogClient(): PublicCatalogClient | null {
  const baseUrl = apiBaseUrl();
  return baseUrl ? createPublicCatalogClient(baseUrl) : null;
}

/**
 * Load a public resource and keep its state. `reload` refetches it (the Retry action of the
 * error state, FR-004). `message` is for logs only; screens render i18n text, never it.
 *
 * The loader may be an inline arrow: the latest one is kept in a ref and is not an effect
 * dependency. The resource is refetched only when the API base URL, `dependencies`, or a
 * `reload` call change, so list in `dependencies` every value the loader reads.
 */
export function useCatalogResource<T>(
  load: ResourceLoader<T>,
  dependencies: DependencyList,
): ResourceState<T> & { reload: () => void } {
  const [state, setState] = useState<ResourceState<T>>({ status: 'loading' });
  const [generation, setGeneration] = useState(0);
  const baseUrl = apiBaseUrl();
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  });

  useEffect(() => {
    if (!baseUrl) {
      setState({
        status: 'error',
        message: MISSING_API_BASE_URL,
        error: new Error('EXPO_PUBLIC_API_BASE_URL is not configured.'),
      });
      return;
    }

    const controller = new AbortController();
    setState({ status: 'loading' });

    try {
      const client = createPublicCatalogClient(baseUrl);
      loadRef.current(client, controller.signal).then(
        (data) => {
          if (!controller.signal.aborted) {
            setState({ status: 'success', data });
          }
        },
        (error: unknown) => {
          if (!controller.signal.aborted) {
            setState({
              status: 'error',
              message: error instanceof Error ? error.message : 'The API request failed.',
              error,
            });
          }
        },
      );
    } catch (error: unknown) {
      setState({
        status: 'error',
        message: error instanceof Error ? error.message : 'The API request failed.',
        error,
      });
    }

    return () => controller.abort();
  }, [baseUrl, generation, ...dependencies]);

  const reload = useCallback(() => setGeneration((value) => value + 1), []);
  return { ...state, reload };
}
