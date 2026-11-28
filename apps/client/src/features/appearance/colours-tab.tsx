/**
 * Colours tab (feature 005, US1; ui-contract § Colours tab): a ready-made palette or a custom
 * main and accent colour, the contrast problems in plain language, and one-action fixes.
 * The server derives and checks the palette (research §3); Publish stays disabled while any
 * check fails (FR-005).
 *
 * Feature 007 (US14) adds the optional secondary colour (empty = derived, FR-097), the Subtle,
 * Balanced, and Vivid intensity (FR-098), the header and footer colour choices (FR-099), and the
 * nearest-shade offer for the secondary colour. Choosing a preset also sets its secondary colour
 * (FR-100). A result is always a line of text, with an icon, never colour alone (FR-103).
 */
import type {
  ColorIntensity,
  ColorRole,
  ColorSettings,
  PaletteInput,
  PaletteResult,
  PresetPalette,
} from '@iris/api-client';
import CircleAlert from 'lucide-react-native/icons/circle-alert';
import CircleCheck from 'lucide-react-native/icons/circle-check';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { AccessibilityInfo, Platform, View } from 'react-native';

import { useLocalized } from '../../i18n/localized-text';
import { Button } from '../../ui/button';
import { Icon } from '../../ui/icon';
import { Label } from '../../ui/label';
import { RadioGroup, RadioGroupItem } from '../../ui/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select';
import { Text } from '../../ui/text';
import { ToggleGroup, ToggleGroupItem } from '../../ui/toggle-group';
import { cn } from '../../ui/utils';
import { ColourField } from './colour-field';
import { contrastMessage } from './contrast-messages';

const CUSTOM = 'custom';
const INTENSITIES: readonly ColorIntensity[] = ['subtle', 'balanced', 'vivid'];
const CHOICES: readonly ColorRole[] = ['neutral', 'main', 'accent', 'secondary'];

type Colours = Required<ColorSettings>;

function ChoiceSelect({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: ColorRole;
  onChange: (value: ColorRole) => void;
}) {
  const { t } = useTranslation();
  const options = CHOICES.map((choice) => ({
    value: choice,
    label: t(`branding.colours.choice.${choice}`),
  }));
  return (
    <View className="gap-1">
      <Label nativeID={id}>{label}</Label>
      <Select
        value={options.find((option) => option.value === value)}
        onValueChange={(option) => option && onChange(option.value as ColorRole)}
      >
        <SelectTrigger aria-labelledby={id} className="min-w-48">
          <SelectValue placeholder={options[0].label} />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value} label={option.label} />
          ))}
        </SelectContent>
      </Select>
    </View>
  );
}

function Swatch({ colour, name }: { colour: string; name: string }) {
  return (
    <View
      role="img"
      aria-label={name}
      className="border-divider h-6 w-6 rounded-full border"
      style={{ backgroundColor: colour }}
    />
  );
}

function PresetCard({ preset, selected }: { preset: PresetPalette; selected: boolean }) {
  const { t } = useTranslation();
  const name = useLocalized(preset.name);
  return (
    <View className="flex-row items-center gap-3">
      <RadioGroupItem value={preset.id} aria-labelledby={`preset-${preset.id}`} />
      <View className="flex-row gap-1">
        <Swatch
          colour={preset.main}
          name={t('branding.colours.mainSwatch', { colour: preset.main })}
        />
        <Swatch
          colour={preset.accent}
          name={t('branding.colours.accentSwatch', { colour: preset.accent })}
        />
      </View>
      <Label nativeID={`preset-${preset.id}`} className={cn(selected && 'font-sans-semibold')}>
        {name.text}
      </Label>
    </View>
  );
}

export function ColoursTab({
  palette,
  colours,
  presets,
  preview,
  onChange,
  onColoursChange,
}: {
  palette: PaletteInput;
  colours: Colours;
  presets: PresetPalette[];
  preview: PaletteResult | null;
  /** A palette change, with the colour settings it implies (a preset sets the secondary). */
  onChange: (palette: PaletteInput, colours?: Partial<Colours>) => void;
  onColoursChange: (colours: Partial<Colours>) => void;
}) {
  const { t } = useTranslation();
  const selected = palette.kind === 'preset' ? palette.presetId : CUSTOM;
  const main = palette.kind === 'custom' ? palette.main : (preview?.main ?? '#243329');
  const accent = palette.kind === 'custom' ? palette.accent : (preview?.accent ?? '#9c5b42');
  const failing = preview?.checks.filter((check) => !check.passes) ?? [];
  const announced = useRef<number | null>(null);

  useEffect(() => {
    if (!preview || announced.current === failing.length) return;
    announced.current = failing.length;
    const message = failing.length
      ? t('branding.announce.failures', { count: failing.length })
      : t('branding.announce.previewUpdated');
    if (Platform.OS !== 'web') AccessibilityInfo.announceForAccessibility(message);
  }, [preview, failing.length, t]);

  const choose = (value: string) => {
    if (value === CUSTOM) onChange({ kind: 'custom', main, accent });
    else {
      const preset = presets.find((candidate) => candidate.id === value);
      onChange(
        { kind: 'preset', presetId: value as PresetPalette['id'] },
        { secondaryColor: preset?.secondary ?? null },
      );
    }
  };

  return (
    <View className="gap-6">
      <View className="gap-3">
        <Text variant="h3">{t('branding.colours.presetsTitle')}</Text>
        <RadioGroup
          value={selected}
          onValueChange={choose}
          aria-label={t('branding.colours.presetsTitle')}
          className="gap-3"
        >
          {presets.map((preset) => (
            <PresetCard key={preset.id} preset={preset} selected={selected === preset.id} />
          ))}
          <View className="flex-row items-center gap-3">
            <RadioGroupItem value={CUSTOM} aria-labelledby="preset-custom" />
            <Label nativeID="preset-custom">{t('branding.colours.custom')}</Label>
          </View>
        </RadioGroup>
      </View>

      {palette.kind === 'custom' ? (
        <View className="flex-row flex-wrap gap-6">
          <ColourField
            id="appearance-main"
            label={t('branding.colours.main')}
            value={palette.main}
            onChange={(colour) => onChange({ ...palette, main: colour })}
          />
          <ColourField
            id="appearance-accent"
            label={t('branding.colours.accent')}
            value={palette.accent}
            onChange={(colour) => onChange({ ...palette, accent: colour })}
          />
        </View>
      ) : null}

      <View className="gap-2">
        <Text variant="h3">{t('branding.colours.secondary')}</Text>
        <Text className="text-muted text-sm">{t('branding.colours.secondaryHint')}</Text>
        {colours.secondaryColor ? (
          <View className="flex-row flex-wrap items-end gap-4">
            <ColourField
              id="appearance-secondary"
              label={t('branding.colours.secondary')}
              value={colours.secondaryColor}
              onChange={(colour) => onColoursChange({ secondaryColor: colour })}
            />
            <Button
              variant="outline"
              size="sm"
              onPress={() => onColoursChange({ secondaryColor: null })}
            >
              <Text>{t('branding.colours.secondaryClear')}</Text>
            </Button>
          </View>
        ) : (
          <View className="flex-row flex-wrap items-center gap-3">
            <Text className="text-ink">{t('branding.colours.secondaryDerived')}</Text>
            <Button
              variant="outline"
              size="sm"
              onPress={() =>
                onColoursChange({ secondaryColor: preview?.tokens.light.secondary ?? accent })
              }
            >
              <Text>{t('branding.colours.secondaryChoose')}</Text>
            </Button>
          </View>
        )}
      </View>

      <View className="gap-2">
        <Text variant="h3">{t('branding.colours.intensity.title')}</Text>
        <ToggleGroup
          type="single"
          variant="outline"
          value={colours.colorIntensity}
          onValueChange={(value) =>
            value && onColoursChange({ colorIntensity: value as ColorIntensity })
          }
          aria-label={t('branding.colours.intensity.title')}
        >
          {INTENSITIES.map((level, index) => (
            <ToggleGroupItem
              key={level}
              value={level}
              isFirst={index === 0}
              isLast={index === INTENSITIES.length - 1}
              aria-label={t(`branding.colours.intensity.${level}`)}
            >
              <Text>{t(`branding.colours.intensity.${level}`)}</Text>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        {INTENSITIES.map((level) => (
          <Text key={level} className="text-muted text-sm">
            <Text
              className={cn('text-sm', colours.colorIntensity === level && 'font-sans-semibold')}
            >
              {t(`branding.colours.intensity.${level}`)}
              {' - '}
            </Text>
            {t(`branding.colours.intensity.${level}Hint`)}
          </Text>
        ))}
      </View>

      <View className="flex-row flex-wrap gap-6">
        <ChoiceSelect
          id="appearance-header"
          label={t('branding.colours.header')}
          value={colours.headerColor}
          onChange={(headerColor) => onColoursChange({ headerColor })}
        />
        <ChoiceSelect
          id="appearance-footer"
          label={t('branding.colours.footer')}
          value={colours.footerColor}
          onChange={(footerColor) => onColoursChange({ footerColor })}
        />
      </View>

      <View className="gap-2" aria-live="polite">
        <Text variant="h3">{t('branding.contrast.title')}</Text>
        {failing.length === 0 ? (
          <View className="flex-row items-start gap-2">
            <Icon as={CircleCheck} className="text-success mt-0.5 size-4" />
            <Text className="text-success flex-1">{t('branding.contrast.allPass')}</Text>
          </View>
        ) : (
          <>
            {failing.map((check) => (
              <View key={check.id} className="flex-row items-start gap-2">
                <Icon as={CircleAlert} className="text-danger mt-0.5 size-4" />
                <Text className="text-ink flex-1">
                  <Text className="font-sans-semibold">{t('branding.contrast.failedLabel')}</Text>
                  {' - '}
                  {contrastMessage(check, t)}
                </Text>
              </View>
            ))}
            {colours.secondaryColor && preview?.suggestions.secondary ? (
              <View className="flex-row flex-wrap items-center gap-2">
                <Swatch
                  colour={preview.suggestions.secondary}
                  name={preview.suggestions.secondary}
                />
                <Button
                  variant="outline"
                  size="sm"
                  onPress={() => onColoursChange({ secondaryColor: preview.suggestions.secondary })}
                >
                  <Text>
                    {t('branding.contrast.use.secondary', { hex: preview.suggestions.secondary })}
                  </Text>
                </Button>
              </View>
            ) : null}
            {palette.kind === 'custom'
              ? (['main', 'accent'] as const).map((field) => {
                  const suggestion = preview?.suggestions[field];
                  if (!suggestion) return null;
                  return (
                    <View key={field} className="flex-row flex-wrap items-center gap-2">
                      <Swatch colour={suggestion} name={suggestion} />
                      <Button
                        variant="outline"
                        size="sm"
                        onPress={() => onChange({ ...palette, [field]: suggestion })}
                      >
                        <Text>{t(`branding.contrast.use.${field}`, { hex: suggestion })}</Text>
                      </Button>
                    </View>
                  );
                })
              : null}
          </>
        )}
      </View>
    </View>
  );
}
