/**
 * Status and severity badge: colour is never the only signal, so every badge carries text and
 * an icon (FR-041). Tones use the `--color-badge-*` roles (accent keeps its own token), which meet 4.5:1 in both
 * themes.
 */
import CircleAlert from 'lucide-react-native/icons/circle-alert';
import CircleCheck from 'lucide-react-native/icons/circle-check';
import CircleX from 'lucide-react-native/icons/circle-x';
import Info from 'lucide-react-native/icons/info';
import Sparkles from 'lucide-react-native/icons/sparkles';
import { View } from 'react-native';

import { Icon } from './icon';
import { Text } from './text';
import { cn } from './utils';

export type StatusTone = 'success' | 'warning' | 'danger' | 'info' | 'accent' | 'neutral';

const TONES: Record<
  StatusTone,
  { icon: typeof Info | null; text: string; border: string; bg: string }
> = {
  success: {
    icon: CircleCheck,
    text: 'text-badge-success-ink',
    border: 'border-badge-success-ink',
    bg: 'bg-badge-success-bg',
  },
  warning: {
    icon: CircleAlert,
    text: 'text-badge-warning-ink',
    border: 'border-badge-warning-ink',
    bg: 'bg-badge-warning-bg',
  },
  danger: {
    icon: CircleX,
    text: 'text-badge-danger-ink',
    border: 'border-badge-danger-ink',
    bg: 'bg-badge-danger-bg',
  },
  info: {
    icon: Info,
    text: 'text-badge-info-ink',
    border: 'border-badge-info-ink',
    bg: 'bg-badge-info-bg',
  },
  // Plain information: muted ink, no accent colour and no icon (T148).
  neutral: { icon: null, text: 'text-muted', border: 'border-divider', bg: 'bg-card' },
  accent: { icon: Sparkles, text: 'text-accent', border: 'border-accent', bg: 'bg-card' },
};

export function StatusBadge({
  tone,
  label,
  icon,
  className,
  testID,
}: {
  tone: StatusTone;
  label: string;
  icon?: typeof Info;
  className?: string;
  testID?: string;
}) {
  const style = TONES[tone];
  return (
    <View
      testID={testID}
      className={cn(
        'flex-row items-center gap-1 self-start rounded-badge border px-2 py-0.5',
        style.bg,
        style.border,
        className,
      )}
    >
      {(icon ?? style.icon) ? (
        <View testID="status-badge-icon" aria-hidden>
          <Icon as={(icon ?? style.icon) as typeof Info} className={cn('size-3.5', style.text)} />
        </View>
      ) : null}
      <Text className={cn('font-sans-semibold text-sm', style.text)}>{label}</Text>
    </View>
  );
}
