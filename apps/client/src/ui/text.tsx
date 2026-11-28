/**
 * text: copied from React Native Reusables, Uniwind registry
 * (github.com/founded-labs/react-native-reusables@385834c, MIT).
 * Local changes: shadcn colour tokens mapped to Iris tokens; headings use the display serif on the
 * Iris type scale (base 16 px, ratio 1.25) and body text the bundled sans (ui-contract).
 */
import { cn } from './utils';
import { Slot } from '@rn-primitives/slot';
import { cva, type VariantProps } from 'class-variance-authority';
import * as React from 'react';
import { Platform, Text as RNText, type Role } from 'react-native';

const textVariants = cva(
  cn(
    'font-sans text-ink text-base',
    Platform.select({
      web: 'select-text',
    }),
  ),
  {
    variants: {
      variant: {
        default: '',
        h1: cn('font-display text-3xl', Platform.select({ web: 'scroll-m-20 text-balance' })),
        h2: cn(
          'font-display border-divider border-b pb-2 text-2xl',
          Platform.select({ web: 'scroll-m-20 first:mt-0' }),
        ),
        h3: cn('font-display text-xl', Platform.select({ web: 'scroll-m-20' })),
        h4: cn('font-display text-lg', Platform.select({ web: 'scroll-m-20' })),
        p: 'mt-3 leading-7 sm:mt-6',
        blockquote: 'mt-4 border-l-2 pl-3 italic sm:mt-6 sm:pl-6',
        code: cn(
          'bg-divider relative rounded px-[0.3rem] py-[0.2rem] font-mono text-sm font-semibold',
        ),
        lead: 'text-muted text-xl',
        large: 'font-sans-semibold text-lg',
        small: 'font-sans-semibold text-sm leading-none',
        muted: 'text-muted text-sm',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
);

type TextVariantProps = VariantProps<typeof textVariants>;

type TextVariant = NonNullable<TextVariantProps['variant']>;

const ROLE: Partial<Record<TextVariant, Role>> = {
  h1: 'heading',
  h2: 'heading',
  h3: 'heading',
  h4: 'heading',
  blockquote: Platform.select({ web: 'blockquote' as Role }),
  code: Platform.select({ web: 'code' as Role }),
};

const ARIA_LEVEL: Partial<Record<TextVariant, string>> = {
  h1: '1',
  h2: '2',
  h3: '3',
  h4: '4',
};

// Uniwind's handling of `tabular-nums` on native is undocumented here, so set it explicitly.
const NUMERIC_STYLE = { fontVariant: ['tabular-nums' as const] };

const TextClassContext = React.createContext<string | undefined>(undefined);

function Text({
  className,
  asChild = false,
  variant = 'default',
  numeric = false,
  style,
  ...props
}: React.ComponentProps<typeof RNText> &
  React.RefAttributes<typeof RNText> &
  TextVariantProps & {
    asChild?: boolean;
    /** Tabular figures, so columns of numbers (prices, counts, times) line up. */
    numeric?: boolean;
  }) {
  const textClass = React.useContext(TextClassContext);
  const Component = asChild ? Slot : RNText;
  return (
    <Component
      className={cn(
        textVariants({ variant }),
        textClass,
        numeric && Platform.OS === 'web' && 'tabular-nums',
        className,
      )}
      style={numeric && Platform.OS !== 'web' ? [style, NUMERIC_STYLE] : style}
      role={variant ? ROLE[variant] : undefined}
      aria-level={variant ? ARIA_LEVEL[variant] : undefined}
      {...props}
    />
  );
}

export { Text, TextClassContext };
