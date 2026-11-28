/**
 * The appearance control (Light / Dark / Automatic, current option checked) and the FR/EN
 * language switch, shown side by side in the public header, the student personal menu, and
 * admin › My account (FR-037, FR-047, ui-contract § Appearance and language controls). The
 * language switch is styled like the header nav links (T143). Both
 * are keyboard and screen-reader operable (FR-050).
 */
import Monitor from 'lucide-react-native/icons/monitor';
import Moon from 'lucide-react-native/icons/moon';
import Sun from 'lucide-react-native/icons/sun';
import { useTranslation } from 'react-i18next';
import { Platform, View } from 'react-native';

import { LANGUAGES, type Language } from '../i18n';
import { useContentLanguages } from '../i18n/content-languages';
import { Button } from '../ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu';
import { Icon } from '../ui/icon';
import { Text } from '../ui/text';
import { ToggleGroup, ToggleGroupItem } from '../ui/toggle-group';
import { cn } from '../ui/utils';
import { APPEARANCES, type Appearance, setAppearance, useAppearance } from './appearance';
import { setLanguage, useLanguage } from './language';

const APPEARANCE_ICON: Record<Appearance, typeof Sun> = { light: Sun, dark: Moon, system: Monitor };

export function AppearanceControl() {
  const { t } = useTranslation();
  const appearance = useAppearance();
  const current = t(`appearance.${appearance}`);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="touch"
          accessibilityLabel={`${t('appearance.label')} : ${current}`}
          aria-label={`${t('appearance.label')} : ${current}`}
        >
          <Icon as={APPEARANCE_ICON[appearance]} className="size-4" />
          <Text>{current}</Text>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-48">
        <DropdownMenuLabel>{t('appearance.label')}</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={appearance}
          onValueChange={(value) => setAppearance(value as Appearance)}
        >
          {APPEARANCES.map((option) => (
            <DropdownMenuRadioItem key={option} value={option} closeOnPress>
              <Text>{t(`appearance.${option}`)}</Text>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export type LanguageSwitchTone = 'header' | 'body';

/**
 * FR / EN as plain text items in the look of the header nav links: no border, no fill, the
 * current language in the semibold face with a 3 px rounded bar under it. `tone` picks the ink:
 * 'header' on the studio-coloured public header, 'body' (default) on page surfaces. Radio-group
 * semantics, labels and `lang` come from the shared ToggleGroup; touch targets stay 44 px tall.
 */
export function LanguageSwitch({ tone = 'body' }: { tone?: LanguageSwitchTone }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const languages = useContentLanguages();
  if (!languages.includes('en')) return null;
  const ink = tone === 'header' ? 'text-header-ink' : 'text-ink';
  const bar = tone === 'header' ? 'bg-header-ink' : 'bg-primary';
  return (
    <ToggleGroup
      type="single"
      variant="default"
      value={language}
      onValueChange={(value) => {
        if (value === 'fr' || value === 'en') void setLanguage(value);
      }}
      aria-label={t('language.label')}
      accessibilityLabel={t('language.label')}
      className="gap-1"
    >
      {LANGUAGES.map((option: Language) => {
        const current = option === language;
        return (
          <ToggleGroupItem
            key={option}
            value={option}
            accessibilityLabel={t(`language.${option}`)}
            aria-label={t(`language.${option}`)}
            className={cn(
              'relative h-11 min-w-11 rounded-md bg-transparent px-2 active:bg-transparent',
              'sm:h-11 sm:min-w-11 sm:px-2',
              Platform.select({
                web: 'hover:bg-transparent',
              }),
            )}
            {...({ lang: option } as object)}
          >
            <Text
              className={cn(
                ink,
                'group-hover:text-primary',
                current ? 'font-sans-semibold' : 'font-sans',
              )}
            >
              {option.toUpperCase()}
            </Text>
            {current ? (
              <View
                testID={`language-current-${option}`}
                aria-hidden
                className={cn('absolute -bottom-0.5 left-2 right-2 h-[3px] rounded-full', bar)}
              />
            ) : null}
          </ToggleGroupItem>
        );
      })}
    </ToggleGroup>
  );
}

export function PreferenceControls() {
  return (
    <View className="flex-row items-center gap-2">
      <AppearanceControl />
      <LanguageSwitch tone="header" />
    </View>
  );
}
