/**
 * Colour entry (feature 005, FR-007; research §12): a colour-code field plus a swatch picker.
 *
 * - The code field accepts `#rgb` and `#rrggbb` in any case and reports lowercase `#rrggbb`.
 *   An invalid value shows a translated error under the field; the last valid colour stays in
 *   use (spec edge case "invalid colour").
 * - The picker is a popover with 12 hues × 6 shades (OKLCH, precomputed with the studio
 *   service's own conversion), keyboard navigable with the arrow keys; every swatch has a name.
 *
 * The same component works on web and Android; the web `<input type="color">` is not used
 * because the browser picks its language and it is not keyboard friendly.
 */
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, Pressable, View } from 'react-native';

import { Input } from '../../ui/input';
import { Label } from '../../ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '../../ui/popover';
import { Text } from '../../ui/text';
import { cn } from '../../ui/utils';

export const HUES = [
  'red',
  'orange',
  'amber',
  'yellow',
  'lime',
  'green',
  'teal',
  'cyan',
  'blue',
  'indigo',
  'violet',
  'pink',
] as const;
export const SHADES = ['darkest', 'dark', 'mediumDark', 'medium', 'light', 'lightest'] as const;

/** OKLCH L 0.35…0.85, chroma 0.12, hue 25° + 30° steps (one row per hue). */
export const SWATCHES: readonly (readonly string[])[] = [
  ['#6c1517', '#8c3432', '#ad524d', '#ce7069', '#f08f87', '#ffbab3'],
  ['#5c2c00', '#834100', '#a65c20', '#c77a41', '#e89960', '#ffbe91'],
  ['#4c3700', '#6d5000', '#906b00', '#b18827', '#d1a84b', '#f2c86c'],
  ['#3a3f00', '#545b00', '#70790e', '#8d9738', '#acb759', '#cbd779'],
  ['#00480e', '#1e6626', '#3e8343', '#5da260', '#7bc27e', '#9be39d'],
  ['#004538', '#006453', '#00856e', '#11a68b', '#46c6aa', '#6be7c9'],
  ['#004349', '#006169', '#00818c', '#00a2af', '#2cc3d2', '#59e4f3'],
  ['#00405b', '#005d82', '#007bab', '#329acd', '#56baef', '#94d8ff'],
  ['#1b3478', '#345197', '#4f6eb7', '#6b8dd8', '#89acfa', '#b6ceff'],
  ['#412871', '#5b4590', '#7761b0', '#957fd0', '#b39ef2', '#d1c4ff'],
  ['#581e5c', '#753a79', '#945798', '#b474b7', '#d493d8', '#f6b2f9'],
  ['#66153e', '#863359', '#a65175', '#c86e93', '#e98db2', '#ffb5d1'],
];

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

/** `#ABC` → `#aabbcc`; null when the value is not a colour code. */
export function parseHexColour(value: string): string | null {
  const text = value.trim();
  if (!HEX.test(text)) return null;
  const digits = text.slice(1).toLowerCase();
  return `#${digits.length === 3 ? [...digits].map((c) => c + c).join('') : digits}`;
}

/** Index after an arrow key in the 12 × 6 grid (rows are hues, columns shades). */
export function moveInGrid(index: number, key: string): number {
  const columns = SHADES.length;
  const count = HUES.length * columns;
  if (key === 'ArrowRight') return Math.min(index + 1, count - 1);
  if (key === 'ArrowLeft') return Math.max(index - 1, 0);
  if (key === 'ArrowDown') return Math.min(index + columns, count - 1);
  if (key === 'ArrowUp') return Math.max(index - columns, 0);
  return index;
}

export function ColourField({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  /** The current valid colour (`#rrggbb`). */
  value: string;
  onChange: (colour: string) => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState(value);
  const [invalid, setInvalid] = useState(false);
  const [focused, setFocused] = useState(0);
  const swatchRefs = useRef<Array<View | null>>([]);

  useEffect(() => {
    setText(value);
    setInvalid(false);
  }, [value]);

  const type = (next: string) => {
    setText(next);
    const colour = parseHexColour(next);
    setInvalid(colour === null);
    if (colour && colour !== value) onChange(colour);
  };

  const onGridKey = (event: { key: string; preventDefault?: () => void }) => {
    const next = moveInGrid(focused, event.key);
    if (next === focused) return;
    event.preventDefault?.();
    setFocused(next);
    (swatchRefs.current[next] as unknown as { focus?: () => void } | null)?.focus?.();
  };

  const errorId = `${id}-error`;
  return (
    <View className="gap-1.5">
      <Label nativeID={`${id}-label`}>{label}</Label>
      <View className="flex-row items-center gap-2">
        <Popover>
          <PopoverTrigger asChild>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('branding.colour.openPicker', { label })}
              className="border-input-border h-10 w-10 rounded-md border"
              style={{ backgroundColor: value }}
            />
          </PopoverTrigger>
          <PopoverContent className="w-72 gap-2">
            <Text className="font-sans-semibold">{t('branding.colour.pickerTitle')}</Text>
            <View
              role="grid"
              aria-label={t('branding.colour.pickerTitle')}
              className="gap-1"
              {...(Platform.OS === 'web' ? ({ onKeyDown: onGridKey } as object) : {})}
            >
              {SWATCHES.map((row, hue) => (
                <View key={HUES[hue]} role="row" className="flex-row gap-1">
                  {row.map((colour, shade) => {
                    const index = hue * SHADES.length + shade;
                    const name = t('branding.colour.swatch', {
                      hue: t(`branding.colour.hues.${HUES[hue]}`),
                      shade: t(`branding.colour.shades.${SHADES[shade]}`),
                    });
                    return (
                      <Pressable
                        key={colour}
                        ref={(node) => {
                          swatchRefs.current[index] = node;
                        }}
                        {...({ role: 'gridcell' } as object)}
                        accessibilityLabel={name}
                        aria-selected={colour === value}
                        tabIndex={index === focused ? 0 : -1}
                        onFocus={() => setFocused(index)}
                        onPress={() => onChange(colour)}
                        className={cn(
                          'h-8 w-8 rounded-sm',
                          colour === value && 'border-ink border-2',
                          Platform.select({ web: 'focus-visible:outline-2 focus-visible:outline-ring' }),
                        )}
                        style={{ backgroundColor: colour }}
                      />
                    );
                  })}
                </View>
              ))}
            </View>
          </PopoverContent>
        </Popover>
        <Input
          nativeID={id}
          aria-labelledby={`${id}-label`}
          aria-invalid={invalid}
          aria-describedby={invalid ? errorId : undefined}
          autoCapitalize="none"
          autoCorrect={false}
          value={text}
          onChangeText={type}
          className="w-36"
        />
      </View>
      {invalid ? (
        <Text nativeID={errorId} role="alert" className="text-danger text-sm">
          {t('branding.colour.invalid')}
        </Text>
      ) : null}
    </View>
  );
}
