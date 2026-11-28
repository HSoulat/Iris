/**
 * Lets a public screen tell the shell about its page (feature 010, T142, T170). The shell keeps
 * the footer out until a screen has mounted and reported, and no screen is still loading, so a
 * short page is not followed by a window-tall blank and the footer's arrival is an insertion,
 * not a layout shift.
 *
 * Two conditions, both needed. "No screen is loading" alone is not enough: on web the routes are
 * async, so the shell renders before the screen's chunk arrives, nothing is pending yet, and the
 * footer would land in the first viewport and be pushed out when the screen appears (T170).
 * So the footer also waits for at least one mounted screen to have reported (with `false` or
 * `true`; every route under `app/(public)`, `app/(auth)` and `app/(student)` calls the hook).
 *
 * Across navigation inside one shell the number of mounted reporters is tracked, not a latch.
 * When the old screen unmounts and the next one mounts in the same commit, the count never
 * shows zero (updates batch) and the footer stays. If the next screen's chunk arrives later, the
 * count is zero in between and the footer is removed rather than left in the viewport for the
 * new screen to push out. Layouts of different route groups have their own provider.
 */
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

type Delta = (delta: 1 | -1) => void;

interface Registry {
  /** A screen is (not) loading its first data. */
  register: Delta;
  /** A screen that uses the hook is (un)mounted. */
  report: Delta;
}

const PageLoadingContext = createContext<Registry | null>(null);

/** Provides the registry and tells `children` whether the footer may show. */
export function PageLoadingProvider({
  children,
}: {
  children: (footerReady: boolean) => ReactNode;
}) {
  const [pending, setPending] = useState(0);
  const [reporters, setReporters] = useState(0);
  const registry = useMemo<Registry>(
    () => ({
      register: (delta) => setPending((n) => n + delta),
      report: (delta) => setReporters((n) => n + delta),
    }),
    [],
  );
  // Child effects run before any re-render, so a loading screen has registered (pending) in the
  // same batch as it reported (reporters).
  return (
    <PageLoadingContext.Provider value={registry}>
      {children(reporters > 0 && pending === 0)}
    </PageLoadingContext.Provider>
  );
}

/**
 * Report the screen's loading state; an error state counts as loaded. Only the first load
 * counts: once the screen has reported "loaded", a later reload (next week, load more) does not
 * pull the footer out again. Calling the hook at all also marks the screen as reported, which
 * lets the footer in once nothing is loading (T170); a static page passes `false`.
 */
export function usePublicPageLoading(loading: boolean): void {
  const registry = useContext(PageLoadingContext);
  const settled = useRef(false);
  if (!loading) settled.current = true;
  const first = loading && !settled.current;
  useEffect(() => {
    if (!first || !registry) return;
    registry.register(1);
    return () => registry.register(-1);
  }, [first, registry]);
  useEffect(() => {
    if (!registry) return;
    registry.report(1);
    return () => registry.report(-1);
  }, [registry]);
}
