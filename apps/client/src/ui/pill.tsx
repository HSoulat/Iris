/**
 * Ochre pill (design system "Today" and "Best value"): a golden ochre fill with deep cypress text.
 * A small marker, never a large area; the label is always text.
 */
import { View } from 'react-native';

import { Text } from './text';
import { cn } from './utils';

export function Pill({
  children,
  testID,
  className,
}: {
  children: string;
  testID?: string;
  className?: string;
}) {
  return (
    <View testID={testID} className={cn('bg-secondary rounded-badge px-3 py-0.5', className)}>
      <Text className="text-on-secondary text-sm font-sans-semibold">{children}</Text>
    </View>
  );
}
