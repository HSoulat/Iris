/**
 * switch: copied from React Native Reusables, Uniwind registry
 * (github.com/founded-labs/react-native-reusables@385834c, MIT).
 * Local changes: dark-only overrides and raw shadow colours removed (tokens switch per theme); shadcn colour tokens mapped to Iris tokens.
 */
import { cn } from './utils';
import * as SwitchPrimitives from '@rn-primitives/switch';
import { Platform } from 'react-native';

function Switch({
  className,
  ...props
}: React.ComponentProps<typeof SwitchPrimitives.Root>) {
  return (
    <SwitchPrimitives.Root
      className={cn(
        'flex h-[1.15rem] w-8 shrink-0 flex-row items-center rounded-full border border-transparent shadow-sm',
        Platform.select({
          web: 'focus-visible:border-ring focus-visible:ring-ring/50 peer inline-flex outline-none transition-all focus-visible:ring-[3px] disabled:cursor-not-allowed',
        }),
        props.checked ? 'bg-primary' : 'bg-input-border',
        props.disabled && 'opacity-50',
        className
      )}
      {...props}>
      <SwitchPrimitives.Thumb
        className={cn(
          'bg-surface size-4 rounded-full transition-transform',
          Platform.select({
            web: 'pointer-events-none block ring-0',
          }),
          props.checked
            ? ' translate-x-3.5'
            : ' translate-x-0'
        )}
      />
    </SwitchPrimitives.Root>
  );
}

export { Switch };
