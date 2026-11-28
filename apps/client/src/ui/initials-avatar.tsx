/**
 * Neutral placeholder for a teacher without a photo (spec edge case): their initials on the
 * card surface, labelled with their name for assistive technology.
 */
import { View } from 'react-native';

import { Text } from './text';
import { cn } from './utils';

export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  const first = Array.from(words[0])[0] ?? '';
  const last = words.length > 1 ? (Array.from(words[words.length - 1])[0] ?? '') : '';
  return (first + last).toLocaleUpperCase('fr-FR');
}

const SIZES = { sm: 'size-10', md: 'size-16', lg: 'size-24' } as const;
const TEXT = { sm: 'text-base', md: 'text-xl', lg: 'text-2xl' } as const;

export function InitialsAvatar({
  name,
  size = 'md',
  className,
}: {
  name: string;
  size?: keyof typeof SIZES;
  className?: string;
}) {
  return (
    <View
      role="img"
      accessible
      accessibilityLabel={name}
      className={cn(
        'bg-card border-divider items-center justify-center rounded-full border',
        SIZES[size],
        className,
      )}
    >
      <Text aria-hidden className={cn('font-display text-primary', TEXT[size])}>
        {initialsOf(name)}
      </Text>
    </View>
  );
}
