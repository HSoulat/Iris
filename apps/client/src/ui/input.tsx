/**
 * input: copied from React Native Reusables, Uniwind registry
 * (github.com/founded-labs/react-native-reusables@385834c, MIT).
 * Local changes: dark-only overrides and raw shadow colours removed (tokens switch per theme); shadcn colour tokens mapped to Iris tokens; NativeWind's
 * `placeholderClassName` replaced by Uniwind's `placeholderTextColorClassName` with full-strength
 * `muted` (the registry's `muted/50` fails 4.5:1).
 */
import { cn } from './utils';
import { Platform, TextInput } from 'react-native';

function Input({
  className,
  placeholderTextColorClassName,
  ...props
}: React.ComponentProps<typeof TextInput> & React.RefAttributes<TextInput>) {
  return (
    <TextInput
      className={cn(
        ' border-input-border bg-surface text-ink flex h-10 w-full min-w-0 flex-row items-center rounded-md border px-3 py-1 text-base leading-5 shadow-sm sm:h-9',
        props.editable === false &&
          cn(
            'opacity-50',
            Platform.select({ web: 'disabled:pointer-events-none disabled:cursor-not-allowed' })
          ),
        Platform.select({
          web: cn(
            'placeholder:text-muted selection:bg-primary selection:text-on-primary outline-none transition-[color,box-shadow] md:text-sm',
            'focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]',
            'aria-invalid:ring-danger/20 aria-invalid:border-danger'
          ),
        }),
        className
      )}
      placeholderTextColorClassName={cn('text-muted', placeholderTextColorClassName)}
      {...props}
    />
  );
}

export { Input };
