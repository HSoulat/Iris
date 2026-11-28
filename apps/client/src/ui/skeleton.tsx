/**
 * skeleton: copied from React Native Reusables, Uniwind registry
 * (github.com/founded-labs/react-native-reusables@385834c, MIT).
 * Local changes: dark-only overrides and raw shadow colours removed (tokens switch per theme); shadcn colour tokens mapped to Iris tokens; the pulse stops
 * under reduced motion (FR-005); a `style` prop (a reserved height) is merged with the pulse.
 */
import { cn } from './utils';
import { View } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import * as React from 'react';

const duration = 1000;

function Skeleton({
  className,
  style: extraStyle,
  ...props
}: React.ComponentProps<typeof View> & React.RefAttributes<View>) {
  const sv = useSharedValue(1);
  const reduceMotion = useReducedMotion();

  React.useEffect(() => {
    // Reduced motion: a still placeholder (FR-005).
    if (reduceMotion) return;
    sv.value = withRepeat(withTiming(0.5, { duration }), -1, true);
  }, [reduceMotion, sv]);

  const style = useAnimatedStyle(
    () => ({
      opacity: sv.value,
    }),
    [sv]
  );
  return (
    <Animated.View
      style={[style, extraStyle]}
      className={cn('bg-card rounded-md', className)}
      {...props}
    />
  );
}

export { Skeleton };
