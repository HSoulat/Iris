/**
 * button: copied from React Native Reusables, Uniwind registry
 * (github.com/founded-labs/react-native-reusables@385834c, MIT).
 * Local changes: dark-only overrides and raw shadow colours removed (tokens switch per theme); shadcn colour tokens mapped to Iris tokens.
 */
import { TextClassContext } from './text';
import { cn } from './utils';
import { cva, type VariantProps } from 'class-variance-authority';
import { linkPress } from './link-pressable';
import { FOCUS_RING } from './link-focus';
import { Platform, Pressable } from 'react-native';

const buttonVariants = cva(
  cn(
    'group shrink-0 flex-row items-center justify-center gap-2 rounded-md shadow-none',
    Platform.select({
      web: `${FOCUS_RING} aria-invalid:ring-danger/20 aria-invalid:border-danger whitespace-nowrap transition-all disabled:pointer-events-none [&_svg:not([class*='size-'])]:size-4 [&_svg]:pointer-events-none [&_svg]:shrink-0`,
    }),
  ),
  {
    variants: {
      variant: {
        default: cn(
          'bg-primary active:bg-primary/90 shadow-sm',
          Platform.select({ web: 'hover:bg-primary/90' }),
        ),
        destructive: cn(
          'bg-danger active:bg-danger/90 shadow-sm',
          Platform.select({
            web: 'hover:bg-danger/90',
          }),
        ),
        outline: cn(
          'border-input-border bg-surface active:bg-divider border shadow-sm',
          Platform.select({
            web: 'hover:bg-divider',
          }),
        ),
        secondary: cn(
          'bg-card active:bg-card/80 shadow-sm',
          Platform.select({ web: 'hover:bg-card/80' }),
        ),
        ghost: cn('active:bg-divider', Platform.select({ web: 'hover:bg-divider' })),
        link: '',
      },
      size: {
        default: cn('h-10 px-4 py-2 sm:h-9', Platform.select({ web: 'has-[>svg]:px-3' })),
        sm: cn('h-9 gap-1.5 rounded-md px-3 sm:h-8', Platform.select({ web: 'has-[>svg]:px-2.5' })),
        lg: cn('h-12 gap-2.5 rounded-md px-6', Platform.select({ web: 'has-[>svg]:px-5' })),
        icon: 'h-10 w-10 sm:h-9 sm:w-9',
        // 44 px on every breakpoint, for the public pages' header and calls to action (T166).
        touch: cn('h-11 px-4 py-2', Platform.select({ web: 'has-[>svg]:px-3' })),
        touchIcon: 'h-11 w-11',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
);

const buttonTextVariants = cva(
  cn(
    'text-ink text-sm font-medium',
    Platform.select({ web: 'pointer-events-none transition-colors' }),
  ),
  {
    variants: {
      variant: {
        default: 'text-on-primary',
        destructive: 'text-surface',
        outline: cn('group-active:text-ink', Platform.select({ web: 'group-hover:text-ink' })),
        secondary: 'text-ink',
        ghost: 'group-active:text-ink',
        link: cn(
          'text-primary group-active:underline',
          Platform.select({ web: 'underline-offset-4 hover:underline group-hover:underline' }),
        ),
      },
      size: {
        default: '',
        sm: '',
        lg: 'font-sans-semibold text-base font-semibold',
        icon: '',
        touch: '',
        touchIcon: '',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
);

type ButtonProps = React.ComponentProps<typeof Pressable> &
  React.RefAttributes<typeof Pressable> & { onClick?: (event: unknown) => void } & VariantProps<
    typeof buttonVariants
  >;

// `onClick` comes from `<Link asChild>` on web; see `linkPress`.
function Button({ className, variant, size, onClick, onPress, ...props }: ButtonProps) {
  return (
    <TextClassContext.Provider value={buttonTextVariants({ variant, size })}>
      <Pressable
        className={cn(props.disabled && 'opacity-50', buttonVariants({ variant, size }), className)}
        role="button"
        {...props}
        onPress={linkPress(onClick, onPress)}
      />
    </TextClassContext.Provider>
  );
}

export { Button, buttonTextVariants, buttonVariants };
export type { ButtonProps };
