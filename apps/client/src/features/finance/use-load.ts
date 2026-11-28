import { useCallback, useEffect, useState } from 'react';

export type Load<T> =
  | { status: 'loading' }
  | { status: 'error'; error: unknown }
  | { status: 'success'; data: T };

/** Load once per `load` identity; `reload` runs it again. */
export function useLoad<T>(load: (signal: AbortSignal) => Promise<T>): {
  state: Load<T>;
  reload: () => void;
} {
  const [state, setState] = useState<Load<T>>({ status: 'loading' });
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setState({ status: 'loading' });
    Promise.resolve()
      .then(() => load(controller.signal))
      .then(
        (data) => !controller.signal.aborted && setState({ status: 'success', data }),
        (error: unknown) => !controller.signal.aborted && setState({ status: 'error', error }),
      );
    return () => controller.abort();
  }, [load, generation]);
  return { state, reload: useCallback(() => setGeneration((value) => value + 1), []) };
}
