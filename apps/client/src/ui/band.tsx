/**
 * Band (feature 010, R13): a full-width page section. The outer View spans the page and carries
 * the background (`surface` alabaster, `section` sand, or `header` for the page-title band, the `page-header-bg` role of the colour intensity, FR-022b), a hairline bottom border, and the
 * vertical padding; the inner container centres the content at `max-w-6xl`. A band's tone follows its content (cards sit on `surface`, see the design system bands). Cards inside a band keep their own corners; the band itself has none. Use
 * `className` to override the outer padding (a tight page header) and `innerClassName` to keep
 * narrower content (`max-w-3xl`) left-aligned inside the container.
 */
import type { ReactNode } from 'react';
import { View } from 'react-native';

import { cn } from './utils';

export type BandTone = 'surface' | 'section' | 'header';

export function Band({
  tone,
  children,
  className,
  innerClassName,
  testID,
}: {
  tone: BandTone;
  children: ReactNode;
  /** Extra classes for the outer band, e.g. a padding override. */
  className?: string;
  /** Extra classes for the inner container, e.g. `max-w-3xl` for text pages. */
  innerClassName?: string;
  testID?: string;
}) {
  return (
    <View
      testID={testID}
      className={cn(
        'border-divider w-full border-b py-10 md:py-16',
        tone === 'section' && 'bg-section-bg',
        tone === 'header' && 'bg-page-header-bg',
        tone === 'surface' && 'bg-surface',
        className,
      )}
    >
      <View className={cn('mx-auto w-full max-w-6xl px-4', innerClassName)}>{children}</View>
    </View>
  );
}
