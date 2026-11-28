/**
 * PageHeader (feature 007, ui-contract § Shared patterns): the single `h1` of a screen, an
 * optional description, and the page actions. Actions sit to the right of the title from 768 px
 * and below it on phones. The band uses the `page-header-bg` role (FR-021, FR-022b). Built on the Iris
 * text and button primitives (the T001 fallback), with the same props whichever library backs it.
 */
import type { ReactNode } from 'react';
import { useWindowDimensions, View } from 'react-native';

import { Text } from './text';
import { Tooltip, TooltipContent, TooltipTrigger } from './tooltip';
import { cn } from './utils';

/** Width from which tables, side-by-side headers, and inline form actions apply. */
export const WIDE_BREAKPOINT = 768;

export function useIsWide(): boolean {
  return useWindowDimensions().width >= WIDE_BREAKPOINT;
}

export function PageHeader({
  title,
  titleLang,
  description,
  descriptionLang,
  actions,
  className,
  focusableTitle = false,
  inlineActions = false,
  variant = 'default',
}: {
  title: string;
  /** BCP 47 tag of `title` when it is shown in a fallback language (WCAG 3.1.2). */
  titleLang?: string;
  description?: string;
  /** Same as `titleLang`, for the description. */
  descriptionLang?: string;
  actions?: ReactNode;
  className?: string;
  /**
   * For titles of unbounded length (a class name): the title wraps, takes keyboard focus with
   * its full text as accessible name, and shows that text in a tooltip on hover and focus.
   */
  focusableTitle?: boolean;
  /** Keeps the actions beside the title on phones too (compact actions only, e.g. icon buttons). */
  inlineActions?: boolean;
  /**
   * `public`: no sand fill; a short primary rule above a large display title (public pages, set
   * inside a `Band`). `default`: the sand header of admin and student screens.
   */
  variant?: 'default' | 'public';
}) {
  const wide = useIsWide();
  const isPublic = variant === 'public';
  // `lang` is web-only (react-native-web forwards it); RN's Text types omit it.
  const titleClass = cn('break-words', isPublic && 'text-ink text-4xl md:text-5xl');
  const titleProps = titleLang ? ({ lang: titleLang } as object) : {};
  const descriptionProps = descriptionLang ? ({ lang: descriptionLang } as object) : {};
  return (
    <View
      className={cn(isPublic ? 'gap-4' : 'bg-page-header-bg px-4 py-4 md:px-6 md:py-6', className)}
    >
      {isPublic ? (
        <View testID="page-header-rule" className="bg-primary h-[3px] w-8 rounded-full" />
      ) : null}
      <View
        testID="page-header-row"
        className={cn(
          wide
            ? 'flex-row items-start justify-between gap-4'
            : inlineActions
              ? 'flex-row items-start justify-between gap-2'
              : 'flex-col gap-3',
        )}
      >
        <View className="min-w-0 flex-1 gap-1">
          {focusableTitle ? (
            <Text variant="h1" className={titleClass}>
              <Tooltip>
                <TooltipTrigger asChild>
                  {/* `tabIndex` is web-only (react-native-web forwards it); RN's Text types omit
                      it. The trigger sits inside the heading, so the h1 keeps its role and level
                      and its name is the title text. */}
                  {/* The trigger's own Text would reset to body size, so it repeats the h1 look. */}
                  <Text
                    className={cn('font-display text-3xl', titleClass)}
                    {...titleProps}
                    {...({ tabIndex: 0 } as object)}
                  >
                    {title}
                  </Text>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  <Text>{title}</Text>
                </TooltipContent>
              </Tooltip>
            </Text>
          ) : (
            <Text variant="h1" className={titleClass} {...titleProps}>
              {title}
            </Text>
          )}
          {description ? (
            <Text variant="muted" {...descriptionProps}>
              {description}
            </Text>
          ) : null}
        </View>
        {actions ? (
          <View
            testID="page-header-actions"
            className={cn(
              'flex-row items-center gap-2',
              wide || !inlineActions ? 'flex-wrap' : 'shrink-0',
              wide ? 'justify-end' : '',
            )}
          >
            {actions}
          </View>
        ) : null}
      </View>
    </View>
  );
}
