/**
 * Studio photographs and teacher portraits (FR-042, research §3). Images keep their original
 * colours in both themes (never filtered) and sit in a 1 px `divider` frame so they stay
 * distinct from the background. Alt text is required (FR-030). The server publishes WebP at
 * 480, 960, and 1600 px; expo-image picks the width that fits.
 *
 * Accessibility: on web, expo-image renders a container div around an inner `<img alt>` and
 * forwards `role` to the div without a name, which axe flags (`role-img-alt`) and which
 * exposes two images. So on web only `alt` is set (the inner `<img>` is the one named image);
 * on native, `accessible` + `accessibilityLabel` + `role="img"` name the view.
 */
import { Image, type ImageContentPosition } from 'expo-image';
import { Platform, View } from 'react-native';

import { cn } from './utils';

export const PHOTO_WIDTHS = [480, 960, 1600] as const;

export type PhotoSource = { uri: string; width: number };

/** Sources for one media asset, given a URL builder for each published width. */
export function photoSources(
  urlFor: (width: (typeof PHOTO_WIDTHS)[number]) => string,
): PhotoSource[] {
  return PHOTO_WIDTHS.map((width) => ({ uri: urlFor(width), width }));
}

export function Photo({
  sources,
  alt,
  aspectRatio = 4 / 3,
  priority = 'normal',
  contentPosition,
  fill = false,
  className,
}: {
  sources: PhotoSource[];
  alt: string;
  aspectRatio?: number;
  /** `high` for the home hero (LCP, SC-006). */
  priority?: 'low' | 'normal' | 'high';
  /** Where the crop is anchored (object-position on web); default centred. `{ top: 0 }` keeps faces. */
  contentPosition?: ImageContentPosition;
  /** Fill the parent box (width and height 100%, cover) instead of keeping `aspectRatio`. */
  fill?: boolean;
  className?: string;
}) {
  return (
    <View className={cn('border-divider bg-card overflow-hidden rounded-card border', className)}>
      <Image
        source={sources}
        alt={alt}
        accessibilityLabel={alt}
        {...(Platform.OS === 'web' ? {} : { accessible: true, role: 'img' as const })}
        contentFit="cover"
        contentPosition={contentPosition}
        priority={priority}
        style={fill ? { width: '100%', height: '100%' } : { width: '100%', aspectRatio }}
      />
    </View>
  );
}
