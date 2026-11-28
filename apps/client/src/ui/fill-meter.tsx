import { View } from 'react-native';

import { Text } from './text';
import { cn } from './utils';

export type FillState = 'normal' | 'low' | 'full';

/** Spots left at or under which a class is shown in the warning tone. */
const LOW_SPOTS = 3;

export function fillState(booked: number, capacity: number): FillState {
  const left = capacity - booked;
  if (left <= 0) return 'full';
  return left <= LOW_SPOTS ? 'low' : 'normal';
}

/**
 * Booked / capacity as text with a decorative bar. The bar is hidden from assistive tech; the
 * numbers are in the text, whose `accessibilityLabel` spells them out. Colours are theme tokens.
 */
export function FillMeter({
  booked,
  capacity,
  label,
  accessibilityLabel,
  fullLabel,
}: {
  booked: number;
  capacity: number;
  /** Visible text, e.g. "3 / 12". */
  label: string;
  accessibilityLabel?: string;
  /** Shown next to the numbers in the full state. */
  fullLabel?: string;
}) {
  const state = fillState(booked, capacity);
  const ratio = capacity > 0 ? Math.max(0, Math.min(1, booked / capacity)) : 1;
  return (
    <View testID="fill-meter" data-state={state} className="w-full gap-1">
      <View
        testID="fill-meter-track"
        aria-hidden
        importantForAccessibility="no-hide-descendants"
        className="bg-divider h-2 w-full overflow-hidden rounded-full"
      >
        <View
          testID="fill-meter-bar"
          className={cn(
            'h-2 rounded-full',
            state === 'full' ? 'bg-accent' : state === 'low' ? 'bg-warning' : 'bg-primary',
          )}
          style={{ width: `${ratio * 100}%` }}
        />
      </View>
      <Text
        numeric
        variant="muted"
        accessibilityLabel={accessibilityLabel}
        className={cn(state === 'low' && 'text-warning')}
      >
        {fullLabel && state === 'full' ? `${label} · ${fullLabel}` : label}
      </Text>
    </View>
  );
}
