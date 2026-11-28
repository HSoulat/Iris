/**
 * separator: copied from React Native Reusables, Uniwind registry
 * (github.com/founded-labs/react-native-reusables@385834c, MIT).
 * Local changes: shadcn colour tokens mapped to Iris tokens.
 */
import { cn } from './utils';
import * as SeparatorPrimitive from '@rn-primitives/separator';

function Separator({
  className,
  orientation = 'horizontal',
  decorative = true,
  ...props
}: React.ComponentProps<typeof SeparatorPrimitive.Root>) {
  return (
    <SeparatorPrimitive.Root
      decorative={decorative}
      orientation={orientation}
      className={cn(
        'bg-divider shrink-0',
        orientation === 'horizontal' ? 'h-[1px] w-full' : 'h-full w-[1px]',
        className
      )}
      {...props}
    />
  );
}

export { Separator };
