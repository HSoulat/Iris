/**
 * Admin lists (feature 002, T110; FR-028): server-side search and filters, cursor pages of 50,
 * and "Load more". The server does the filtering and the paging; the client only keeps the
 * pages it has fetched and asks for the next one with the cursor the last page returned.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import { Label } from '../../ui/label';
import { EmptyState, ErrorState, LoadingSkeleton } from '../../ui/states';
import { Text } from '../../ui/text';
import { ToggleGroup, ToggleGroupItem } from '../../ui/toggle-group';

/** Rows per page asked of every admin list (FR-028). */
export const PAGE_SIZE = 50;
/** Wait after the last keystroke before the search goes to the server. */
export const SEARCH_DEBOUNCE_MS = 300;

/** The shape every admin list endpoint answers with. */
export interface CursorPage<T> {
  items: T[];
  page: { nextCursor: string | null };
}

export type PagedState<T> =
  | { status: 'loading' }
  | { status: 'error'; error: unknown }
  | {
      status: 'ready';
      items: T[];
      nextCursor: string | null;
      loadingMore: boolean;
      /** The last "Load more" failed; the pages already shown stay. */
      moreError: unknown | null;
    };

export type FetchPage<T> = (
  cursor: string | undefined,
  signal: AbortSignal,
) => Promise<CursorPage<T>>;

/**
 * The first page of a list, then more on demand. `fetchPage` must be memoized on the query: a new
 * identity (a new search or filter) starts again from the first page. `reload` refetches the
 * first page and keeps what is shown until it arrives.
 */
export function usePagedList<T>(fetchPage: FetchPage<T>) {
  const [state, setState] = useState<PagedState<T>>({ status: 'loading' });
  const [generation, setGeneration] = useState(0);
  const latest = useRef(state);
  latest.current = state;
  const controller = useRef<AbortController | null>(null);

  useEffect(() => {
    const abort = new AbortController();
    controller.current = abort;
    // A reload keeps the rows on screen; a new query starts blank.
    setState((current) =>
      current.status === 'ready' && generation > 0 ? current : { status: 'loading' },
    );
    fetchPage(undefined, abort.signal).then(
      (page) =>
        !abort.signal.aborted &&
        setState({
          status: 'ready',
          items: page.items,
          nextCursor: page.page?.nextCursor ?? null,
          loadingMore: false,
          moreError: null,
        }),
      (error: unknown) => !abort.signal.aborted && setState({ status: 'error', error }),
    );
    return () => abort.abort();
  }, [fetchPage, generation]);

  const loadMore = useCallback(async () => {
    const current = latest.current;
    const abort = controller.current;
    if (current.status !== 'ready' || !current.nextCursor || current.loadingMore || !abort) return;
    setState({ ...current, loadingMore: true, moreError: null });
    try {
      const page = await fetchPage(current.nextCursor, abort.signal);
      if (abort.signal.aborted) return;
      setState((now) =>
        now.status === 'ready'
          ? {
              ...now,
              items: [...now.items, ...page.items],
              nextCursor: page.page?.nextCursor ?? null,
              loadingMore: false,
            }
          : now,
      );
    } catch (error: unknown) {
      if (abort.signal.aborted) return;
      setState((now) =>
        now.status === 'ready' ? { ...now, loadingMore: false, moreError: error } : now,
      );
    }
  }, [fetchPage]);

  const reload = useCallback(() => setGeneration((value) => value + 1), []);
  return { state, loadMore, reload };
}

/** Every page of a list, following `nextCursor` to the end (for work that must not skip a row). */
export async function loadAllPages<T>(fetchPage: FetchPage<T>, signal: AbortSignal): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | undefined;
  do {
    const page = await fetchPage(cursor, signal);
    items.push(...page.items);
    cursor = page.page?.nextCursor ?? undefined;
  } while (cursor);
  return items;
}

/** A search box that reports the trimmed text once typing pauses; empty reports `undefined`. */
export function SearchBox({
  id,
  label,
  onSearch,
  initialValue = '',
  debounceMs = SEARCH_DEBOUNCE_MS,
}: {
  id: string;
  label: string;
  /** The text the box starts with, for a search kept in the route. */
  initialValue?: string;
  onSearch: (query: string | undefined) => void;
  debounceMs?: number;
}) {
  const [text, setText] = useState(initialValue);
  const first = useRef(true);
  const report = useRef(onSearch);
  report.current = onSearch;
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const timer = setTimeout(() => report.current(text.trim() || undefined), debounceMs);
    return () => clearTimeout(timer);
  }, [text, debounceMs]);
  return (
    <View className="gap-1 min-w-48">
      <Label nativeID={id}>{label}</Label>
      <Input
        aria-labelledby={id}
        accessibilityLabel={label}
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="search"
        value={text}
        onChangeText={setText}
      />
    </View>
  );
}

/** The toggle value standing for "all" (a group item needs a non-empty value). */
const ALL = 'all';

export interface StatusOption<S extends string> {
  value: S | '';
  label: string;
}

/** A one-of filter; the empty value means "all". */
export function StatusFilter<S extends string>({
  id,
  label,
  value,
  options,
  onChange,
}: {
  id: string;
  label: string;
  value: S | '';
  options: Array<StatusOption<S>>;
  onChange: (value: S | '') => void;
}) {
  return (
    <View className="gap-1">
      <Label nativeID={id}>{label}</Label>
      <ToggleGroup
        type="single"
        variant="outline"
        aria-labelledby={id}
        value={value || ALL}
        onValueChange={(next) => onChange(next && next !== ALL ? (next as S) : '')}
      >
        {options.map((option, index) => (
          <ToggleGroupItem
            key={option.value || ALL}
            value={option.value || ALL}
            isFirst={index === 0}
            isLast={index === options.length - 1}
            aria-label={option.label}
            // The group is `w-fit`: without `flex-none` the items shrink to their text, and the
            // size's `sm:px-2` would otherwise outrank the shared `px-3` on wide screens.
            className="flex-none px-3 sm:px-3"
          >
            <Text>{option.label}</Text>
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </View>
  );
}

/** The "all, draft, published, archived" choices shared by content and offers. */
export function useStatusOptions(statuses: string[]): Array<StatusOption<string>> {
  const { t } = useTranslation();
  return [
    { value: '', label: t('admin.list.statusAll') },
    ...statuses.map((status) => ({ value: status, label: t(`admin.list.status.${status}`) })),
  ];
}

/** Loading, error, and empty states around the rows, then "Load more" under them. */
export function PagedRows<T>({
  paged,
  renderRow,
  emptyTitle,
  errorKey,
  rowKey,
  select,
  testID,
}: {
  paged: ReturnType<typeof usePagedList<T>>;
  renderRow: (item: T) => ReactNode;
  rowKey: (item: T) => string;
  /** Narrow or order the loaded rows before showing them. */
  select?: (items: T[]) => T[];
  testID?: string;
  emptyTitle: string;
  /** i18n key of the plain-language load error. */
  errorKey: string;
}) {
  const { t } = useTranslation();
  const { state, loadMore, reload } = paged;
  if (state.status === 'loading') return <LoadingSkeleton count={2} shape="row" />;
  if (state.status === 'error') {
    return <ErrorState error={state.error} onRetry={reload} messageKey={errorKey} />;
  }
  const items = select ? select(state.items) : state.items;
  if (items.length === 0 && !state.nextCursor) return <EmptyState title={emptyTitle} />;
  return (
    <View className="gap-3">
      <View className="gap-3" role="list" testID={testID}>
        {items.map((item) => (
          <View key={rowKey(item)} role="listitem">
            {renderRow(item)}
          </View>
        ))}
      </View>
      {state.moreError ? (
        <Text role="alert" className="text-danger">
          {t('admin.list.loadMoreError')}
        </Text>
      ) : null}
      {state.nextCursor ? (
        <Button
          variant="outline"
          className="self-start"
          disabled={state.loadingMore}
          onPress={() => void loadMore()}
        >
          <Text>{state.loadingMore ? t('admin.list.loadingMore') : t('admin.list.loadMore')}</Text>
        </Button>
      ) : null}
    </View>
  );
}
