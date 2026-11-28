import * as Linking from 'expo-linking';
import { createElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, Pressable, View } from 'react-native';

import { LINK_FOCUS } from './link-focus';
import { NavIcon, type NavIconName } from './nav-icons';
import { Text } from './text';
import { cn } from './utils';

type ExternalLinkProps = {
  href: string;
  label: string;
  testID?: string;
  className?: string;
  /** Replaces the default `text-primary` link colour (the footer uses its own role). */
  textClassName?: string;
  /** A destination icon beside the label (FR-064); decorative, the label stays visible. */
  icon?: NavIconName;
  /** Colour of the icon, normally the colour role of the surrounding text. */
  iconClassName?: string;
  /** Replaces the default focus style (the footer uses its own ring colour). */
  focusClassName?: string;
};

/**
 * A link to a page outside the app (feature 006, research R7).
 *
 * On web it renders a plain anchor with `target="_blank"` and `rel="noopener noreferrer"`; on
 * native a `Pressable` that hands the URL to the system through `expo-linking`. The accessible
 * name is "<label>, <hint>" (`common.opensExternally`) with the link role, and the text and
 * focus styles match `FooterLink` so contrast and touch target size (`py-1`) stay consistent.
 * A caller `className` is merged after the base styles.
 */
export function ExternalLink({
  href,
  label,
  testID,
  className,
  textClassName,
  icon,
  iconClassName,
  focusClassName,
}: ExternalLinkProps) {
  const { t } = useTranslation();
  const accessibleName = `${label}, ${t('common.opensExternally')}`;
  const text = createElement(
    Text,
    { key: 'text', className: textClassName ?? 'text-primary' },
    label,
  );
  const content = icon
    ? [
        createElement(NavIcon, {
          key: 'icon',
          name: icon,
          label,
          size: 'dense',
          className: iconClassName,
        }),
        text,
      ]
    : text;

  if (Platform.OS === 'web') {
    return createElement(
      'a',
      {
        href,
        target: '_blank',
        rel: 'noopener noreferrer',
        // A raw DOM element: only `data-testid` is valid (`testID` would trigger a React warning).
        'data-testid': testID,
        'aria-label': accessibleName,
        role: 'link',
        className: cn(
          'py-1',
          icon && 'inline-flex flex-row items-center gap-2',
          focusClassName ?? LINK_FOCUS,
          className,
        ),
      },
      content,
    );
  }

  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={accessibleName}
      testID={testID}
      onPress={() => {
        void Linking.openURL(href);
      }}
      className={cn('py-1', className)}
    >
      {icon ? (
        <View className="flex-row items-center gap-2">
          <NavIcon name={icon} label={label} size="dense" className={iconClassName} />
          <Text className={textClassName ?? 'text-primary'}>{label}</Text>
        </View>
      ) : (
        text
      )}
    </Pressable>
  );
}
