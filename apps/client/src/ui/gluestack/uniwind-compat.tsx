/**
 * Uniwind adaptations for the gluestack-ui components copied into this folder.
 *
 * The gluestack CLI templates style third-party components with NativeWind's `cssInterop`.
 * Iris uses Uniwind (no NativeWind runtime), so each `cssInterop(...)` call was removed from
 * the copied files and the components that need a `className` mapping are wrapped here with
 * `withUniwind` instead. See `src/ui/README.md`.
 */
import { PrimitiveIcon, Svg, UIIcon as CoreUIIcon } from '@gluestack-ui/core/icon/creator';
import type React from 'react';
import { Pressable, View } from 'react-native';
import Animated from 'react-native-reanimated';
import { withUniwind } from 'uniwind';

/**
 * The gluestack icon root, with `className` mapped to its size and colour props (replaces
 * NativeWind's `nativeStyleToProp` mapping). Pass the glyph with `as={LucideIcon}`.
 */
type IconProps = React.ComponentPropsWithoutRef<typeof PrimitiveIcon> & {
  className?: string;
};

// The core icon defaults to `role="img"` with no name, which axe rejects (svg-img-alt). Glyphs in
// buttons, check boxes, and inputs are decorative: the control carries the accessible name.
function DecorativeIcon(props: IconProps) {
  return <CoreUIIcon role="presentation" aria-hidden {...props} />;
}

export const UIIcon = withUniwind(DecorativeIcon, {
  width: { fromClassName: 'className', styleProperty: 'width' },
  height: { fromClassName: 'className', styleProperty: 'height' },
  color: { fromClassName: 'className', styleProperty: 'color' },
}) as unknown as React.ForwardRefExoticComponent<
  IconProps & React.RefAttributes<React.ComponentRef<typeof Svg>>
>;

/** Reanimated views with Uniwind `className` support (modal and toast). */
export const AnimatedView = withUniwind(Animated.createAnimatedComponent(View));
export const AnimatedPressable = withUniwind(Animated.createAnimatedComponent(Pressable));
