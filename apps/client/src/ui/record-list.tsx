/**
 * RecordList (feature 007, ui-contract § Shared patterns): admin records as a table from 768 px
 * and as cards below it. Row actions sit in one menu with destructive actions separated; rows
 * page through `usePagedList`; a status is shown as a labelled `StatusBadge`. Tables have a
 * header row, left-aligned text, right-aligned amounts, and rows of at least 44 px; cards use
 * `--radius-card` and a 1 px divider border.
 */
import Ellipsis from 'lucide-react-native/icons/ellipsis';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import type { usePagedList } from '../features/admin/paged-list';
import { Button } from './button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './dropdown-menu';
import { Icon } from './icon';
import { useIsWide } from './page-header';
import { EmptyState, ErrorState, LoadingSkeleton } from './states';
import { Text } from './text';
import { cn } from './utils';

export type RecordColumn<T> = {
  key: string;
  header: string;
  /** A string or any node, such as a `StatusBadge`. */
  render: (item: T) => ReactNode;
  /** Amounts are right-aligned; everything else is left-aligned. */
  align?: 'left' | 'right';
};

export type RowAction = {
  key: string;
  label: string;
  onPress: () => void;
  /** Destructive actions are separated from the others and shown in the danger colour. */
  destructive?: boolean;
};

function RowActionsMenu({ name, actions }: { name: string; actions: RowAction[] }) {
  const { t } = useTranslation();
  const regular = actions.filter((a) => !a.destructive);
  const destructive = actions.filter((a) => a.destructive);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="min-h-6 min-w-6"
          hitSlop={8}
          accessibilityLabel={t('ui.list.rowActions', { name })}
        >
          <Icon as={Ellipsis} className="text-ink size-5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {regular.map((a) => (
          <DropdownMenuItem key={a.key} onPress={a.onPress}>
            <Text>{a.label}</Text>
          </DropdownMenuItem>
        ))}
        {regular.length > 0 && destructive.length > 0 ? <DropdownMenuSeparator /> : null}
        {destructive.map((a) => (
          <DropdownMenuItem key={a.key} variant="destructive" onPress={a.onPress}>
            <Text>{a.label}</Text>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function RecordList<T>({
  columns,
  rowKey,
  rowActions,
  rowName,
  paged,
  emptyTitle,
  errorKey,
}: {
  columns: RecordColumn<T>[];
  rowKey: (item: T) => string;
  rowActions?: (item: T) => RowAction[];
  /** Names the row in its action button, for example the person's name. */
  rowName: (item: T) => string;
  paged: ReturnType<typeof usePagedList<T>>;
  emptyTitle: string;
  /** i18n key of the plain-language load error. */
  errorKey: string;
}) {
  const { t } = useTranslation();
  const wide = useIsWide();
  const { state, loadMore, reload } = paged;
  if (state.status === 'loading') return <LoadingSkeleton rows={3} rowHeight={44} shape="row" />;
  if (state.status === 'error') {
    return <ErrorState error={state.error} onRetry={reload} messageKey={errorKey} />;
  }
  if (state.items.length === 0 && !state.nextCursor) return <EmptyState title={emptyTitle} />;

  const actionsFor = (item: T) => {
    const actions = rowActions?.(item) ?? [];
    return actions.length > 0 ? <RowActionsMenu name={rowName(item)} actions={actions} /> : null;
  };

  return (
    <View className="gap-4">
      {wide ? (
        <View role="table" testID="record-table" className="border-divider rounded-card border">
          <View role="row" className="border-divider bg-card flex-row border-b px-4">
            {columns.map((c) => (
              <View key={c.key} role="columnheader" className="flex-1 justify-center py-3">
                <Text
                  className={cn('font-sans-semibold text-sm', c.align === 'right' && 'text-right')}
                >
                  {c.header}
                </Text>
              </View>
            ))}
            {rowActions ? <View className="w-12" /> : null}
          </View>
          {state.items.map((item) => (
            <View
              key={rowKey(item)}
              role="row"
              className="border-divider min-h-11 flex-row items-center border-b px-4 last:border-b-0"
            >
              {columns.map((c) => (
                <View key={c.key} role="cell" className="flex-1 justify-center py-2">
                  <Text className={cn('text-sm', c.align === 'right' && 'text-right')}>
                    {c.render(item)}
                  </Text>
                </View>
              ))}
              {rowActions ? (
                <View role="cell" testID="record-actions-cell" className="w-12 items-end">
                  {actionsFor(item)}
                </View>
              ) : null}
            </View>
          ))}
        </View>
      ) : (
        <View role="list" className="gap-4">
          {state.items.map((item) => (
            <View
              key={rowKey(item)}
              role="listitem"
              testID="record-card"
              className="bg-card border-divider gap-1 rounded-card border p-4"
            >
              <View className="flex-row items-start justify-between gap-2">
                <View className="flex-1 gap-1">
                  {columns.map((c) => (
                    <View key={c.key} className="gap-0.5">
                      <Text variant="muted">{c.header}</Text>
                      <Text className={cn(c.align === 'right' && 'text-right')}>
                        {c.render(item)}
                      </Text>
                    </View>
                  ))}
                </View>
                {actionsFor(item)}
              </View>
            </View>
          ))}
        </View>
      )}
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
          <Text>{state.loadingMore ? t('admin.list.loadingMore') : t('ui.list.loadMore')}</Text>
        </Button>
      ) : null}
    </View>
  );
}
