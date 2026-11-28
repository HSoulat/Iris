/**
 * Shared data-screen states (FR-004, ui-contract § Required states): content-shaped loading
 * placeholders, empty states with a next action, plain-language errors with Retry, and the
 * live "updated" notice. Error text comes from i18n keys only; the raw error is logged and
 * never rendered (SC-008).
 */
import RefreshCw from 'lucide-react-native/icons/refresh-cw';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { Button } from './button';
import { Icon } from './icon';
import { Skeleton } from './skeleton';
import { Text } from './text';
import { cn } from './utils';

type SkeletonShape = 'card' | 'row' | 'line';

const SHAPE: Record<SkeletonShape, string> = {
  card: 'h-40 w-full rounded-card',
  row: 'h-14 w-full',
  line: 'h-4 w-3/4',
};

/**
 * `rows` and `rowHeight` (px) make the skeleton reserve the space the final content takes
 * (rows x rowHeight), so nothing shifts when it loads. `count` is the older name for `rows`.
 */
export function LoadingSkeleton({
  rows,
  rowHeight,
  count = 3,
  shape = 'card',
  className,
}: {
  rows?: number;
  rowHeight?: number;
  count?: number;
  shape?: SkeletonShape;
  className?: string;
}) {
  const { t } = useTranslation();
  return (
    <View
      className={cn('gap-3', className)}
      accessible
      // A role that allows a name: axe refuses aria-label on a plain div (aria-prohibited-attr).
      role="progressbar"
      accessibilityLabel={t('states.loading')}
      aria-busy
    >
      {Array.from({ length: rows ?? count }, (_, i) => (
        <Skeleton
          key={i}
          testID="skeleton-shape"
          className={cn('bg-divider', SHAPE[shape])}
          style={rowHeight ? { height: rowHeight } : undefined}
        />
      ))}
    </View>
  );
}

export function EmptyState({
  title,
  description,
  actionLabel,
  onAction,
  titleVariant = 'h4',
}: {
  /** Heading level of the title; public pages pass the level that follows their own heading. */
  titleVariant?: 'h2' | 'h3' | 'h4';
  title: string;
  description?: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <View className="bg-card border-divider items-center gap-3 rounded-card border p-6">
      <Text
        variant={titleVariant}
        className={titleVariant === 'h2' ? 'border-b-0 pb-0 text-center text-lg' : 'text-center'}
      >
        {title}
      </Text>
      {description ? <Text className="text-muted text-center">{description}</Text> : null}
      {actionLabel && onAction ? (
        <Button onPress={onAction} accessibilityLabel={actionLabel}>
          <Text>{actionLabel}</Text>
        </Button>
      ) : null}
    </View>
  );
}

export function ErrorState({
  error,
  onRetry,
  messageKey = 'states.error',
}: {
  error?: unknown;
  onRetry: () => void;
  /** An i18n key; never a server or exception message. */
  messageKey?: string;
}) {
  const { t } = useTranslation();
  if (error !== undefined) console.warn('[iris] screen error', error);
  return (
    <View
      className="bg-card border-divider items-center gap-3 rounded-card border p-6"
      role="alert"
    >
      <Text className="text-center">{t(messageKey)}</Text>
      <Button variant="outline" onPress={onRetry} accessibilityLabel={t('common.retry')}>
        <Icon as={RefreshCw} className="size-4" />
        <Text>{t('common.retry')}</Text>
      </Button>
    </View>
  );
}

export function UpdatedNotice({ className }: { className?: string }) {
  const { t } = useTranslation();
  return (
    <View
      testID="updated-notice"
      accessibilityLiveRegion="polite"
      aria-live="polite"
      role="status"
      className={cn('bg-card border-primary rounded-card border-l-4 px-4 py-3', className)}
    >
      <Text>{t('states.updated')}</Text>
    </View>
  );
}
