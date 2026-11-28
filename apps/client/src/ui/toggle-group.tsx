/**
 * toggle-group: copied from React Native Reusables, Uniwind registry
 * (github.com/founded-labs/react-native-reusables@385834c, MIT).
 * Local changes: dark-only overrides and raw shadow colours removed (tokens switch per theme); shadcn colour tokens mapped to Iris tokens.
 * Single-choice groups expose `radiogroup`/`radio` roles: on web the primitive renders a Pressable whose
 * default `button` role would otherwise sit next to Radix's `aria-checked`, which axe rejects.
 */
import { Icon } from './icon';
import { TextClassContext } from './text';
import { toggleVariants } from './toggle';
import { cn } from './utils';
import * as ToggleGroupPrimitive from '@rn-primitives/toggle-group';
import type { VariantProps } from 'class-variance-authority';
import * as React from 'react';
import { Platform } from 'react-native';

const ToggleGroupContext = React.createContext<VariantProps<typeof toggleVariants> | null>(null);

function ToggleGroup({
  className,
  variant,
  size,
  children,
  ...props
}: React.ComponentProps<typeof ToggleGroupPrimitive.Root> & VariantProps<typeof toggleVariants>) {
  return (
    <ToggleGroupPrimitive.Root
      role={props.type === 'single' ? 'radiogroup' : 'group'}
      className={cn(
        'flex flex-row items-center rounded-md shadow-none',
        Platform.select({ web: 'w-fit' }),
        variant === 'outline' && 'shadow-sm',
        className,
      )}
      {...props}
    >
      <ToggleGroupContext.Provider value={{ variant, size }}>
        {children}
      </ToggleGroupContext.Provider>
    </ToggleGroupPrimitive.Root>
  );
}

function useToggleGroupContext() {
  const context = React.useContext(ToggleGroupContext);
  if (context === null) {
    throw new Error(
      'ToggleGroup compound components cannot be rendered outside the ToggleGroup component',
    );
  }
  return context;
}

function ToggleGroupItem({
  className,
  children,
  variant,
  size,
  isFirst,
  isLast,
  ...props
}: React.ComponentProps<typeof ToggleGroupPrimitive.Item> &
  VariantProps<typeof toggleVariants> & {
    isFirst?: boolean;
    isLast?: boolean;
  }) {
  const context = useToggleGroupContext();
  const { value, type } = ToggleGroupPrimitive.useRootContext();
  const selected = ToggleGroupPrimitive.utils.getIsSelected(value, props.value);
  const outline = (context.variant || variant) === 'outline';

  return (
    <TextClassContext.Provider
      value={cn(
        'text-sm text-ink font-medium whitespace-nowrap',
        selected
          ? outline
            ? 'text-on-primary'
            : 'text-ink'
          : Platform.select({ web: 'group-hover:text-muted' }),
      )}
    >
      <ToggleGroupPrimitive.Item
        role={type === 'single' ? 'radio' : undefined}
        className={cn(
          toggleVariants({
            variant: context.variant || variant,
            size: context.size || size,
          }),
          props.disabled && 'opacity-50',
          selected && !outline && 'bg-primary-soft border-primary',
          'min-w-0 shrink-0 rounded-none px-3 whitespace-nowrap shadow-none',
          isFirst && 'rounded-l-md',
          isLast && 'rounded-r-md',
          outline && 'border-l-0',
          outline && isFirst && 'border-l',
          // A filled selected item keeps its left edge: the 1px border overlaps the previous
          // item's right edge (-ml-px) so the group does not change width.
          outline &&
            selected &&
            cn(
              'bg-primary border-primary active:bg-primary z-10',
              !isFirst && 'border-l -ml-px',
              Platform.select({ web: 'hover:bg-primary hover:text-on-primary' }),
            ),
          Platform.select({
            web: 'flex-1 focus:z-10 focus-visible:z-10',
          }),
          className,
        )}
        {...props}
      >
        {children}
      </ToggleGroupPrimitive.Item>
    </TextClassContext.Provider>
  );
}

function ToggleGroupIcon({ className, ...props }: React.ComponentProps<typeof Icon>) {
  const textClass = React.useContext(TextClassContext);
  return <Icon className={cn('size-4 shrink-0', textClass, className)} {...props} />;
}

export { ToggleGroup, ToggleGroupIcon, ToggleGroupItem };
