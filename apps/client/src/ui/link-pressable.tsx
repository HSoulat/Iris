import { forwardRef, type ComponentProps, type ElementRef } from 'react';
import { Pressable } from 'react-native';
import { focusRing } from './link-focus';
import { cn } from './utils';

type ClickEvent = unknown;
type PressHandler = ComponentProps<typeof Pressable>['onPress'];

/**
 * Maps the `onClick` that expo-router's `<Link asChild>` injects into its child onto the
 * Pressable press handler. Returns the `onPress` to give the RN Pressable.
 *
 * Why: on web, expo-router (BaseExpoRouterLink) renders the child with
 * `onClick={handler}`, where the handler calls the user's `onPress` and then navigates
 * client-side after `preventDefault()`. react-native-web's Pressable spreads its own
 * PressResponder `onClick` (which only calls `onPress`) over that prop, so the router handler
 * never runs and the browser follows the `<a href>` with a full page load. With an `onClick`
 * we call only that (it already runs the user's `onPress`, so calling both would run it
 * twice); otherwise we call `onPress`.
 */
function linkPress(
  onClick: ((event: ClickEvent) => void) | undefined,
  onPress: PressHandler,
): PressHandler {
  if (onClick) return (event) => onClick(event);
  return onPress;
}

type LinkPressableProps = ComponentProps<typeof Pressable> & {
  onClick?: (event: ClickEvent) => void;
};

/** A `Pressable` that works as the child of `<Link asChild>`; see `linkPress`. */
const LinkPressable = forwardRef<ElementRef<typeof Pressable>, LinkPressableProps>(
  function LinkPressable({ onClick, onPress, className, ...props }, ref) {
    return (
      <Pressable
        ref={ref}
        {...props}
        className={cn(focusRing(), className)}
        onPress={linkPress(onClick, onPress)}
      />
    );
  },
);

export { LinkPressable, linkPress };
export type { LinkPressableProps };
