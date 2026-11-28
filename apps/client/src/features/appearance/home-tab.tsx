/**
 * Home page tab (feature 005, US4; ui-contract § Home page tab): reorder and show or hide the
 * sections after the introduction. The introduction holds the main way to the schedule, so it
 * is always first and visible (FR-025). Section visibility is independent of the menu.
 */
import { DEFAULT_HOME_CLASS_COUNT, MAX_HOME_CLASS_COUNT, type HomeSection } from '@iris/api-client';
import Lock from 'lucide-react-native/icons/lock';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { Icon } from '../../ui/icon';
import { Label } from '../../ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select';
import { Text } from '../../ui/text';
import { ReorderList } from './reorder-list';

/**
 * `practical_info` is no longer a home section (the footer shows that information, feature 010
 * T090), but a stored list may still hold it. It is hidden here and appended unchanged to
 * every list passed to `onChange`, so saving never drops it or changes its visibility.
 */
const RETIRED_SECTIONS: readonly HomeSection['key'][] = ['practical_info'];

const COUNTS = Array.from({ length: MAX_HOME_CLASS_COUNT }, (_, i) => i + 1);

/** "Number of classes" on the upcoming-classes row (feature 010, T099): 1 to 12, default 5. */
function ClassCountField({
  value,
  onChange,
}: {
  value: number;
  onChange: (count: number) => void;
}) {
  const { t } = useTranslation();
  const options = COUNTS.map((n) => ({ value: String(n), label: String(n) }));
  return (
    <View className="flex-row items-center gap-2">
      <Label nativeID="home-class-count-label">{t('branding.home.classCount')}</Label>
      <Select
        value={options.find((option) => option.value === String(value))}
        onValueChange={(option) => option && onChange(Number(option.value))}
      >
        <SelectTrigger
          testID="home-class-count"
          aria-labelledby="home-class-count-label"
          className="min-w-20"
        >
          <SelectValue placeholder={String(DEFAULT_HOME_CLASS_COUNT)} />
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

export function HomeTab({
  sections,
  onChange,
}: {
  sections: HomeSection[];
  onChange: (sections: HomeSection[]) => void;
}) {
  const { t } = useTranslation();
  const listed = sections.filter((section) => !RETIRED_SECTIONS.includes(section.key));
  const retired = sections.filter((section) => RETIRED_SECTIONS.includes(section.key));
  return (
    <View className="gap-3">
      <Text className="text-muted">{t('branding.home.independent')}</Text>
      <View
        className="bg-card border-divider gap-1 rounded-card border p-3"
        testID="introduction-row"
      >
        <Text className="font-sans-semibold">{t('branding.home.introduction')}</Text>
        <View className="flex-row items-center gap-1">
          <Icon as={Lock} className="text-muted size-3.5" />
          <Text className="text-muted text-sm">{t('branding.home.introductionNote')}</Text>
        </View>
      </View>
      <ReorderList
        items={listed}
        label={(section) => t(`branding.home.sections.${section.key}`)}
        listLabel={t('branding.home.listLabel')}
        onChange={(next) => onChange([...next, ...retired])}
        renderActions={(section) =>
          section.key === 'upcoming_classes' ? (
            <ClassCountField
              value={section.count ?? DEFAULT_HOME_CLASS_COUNT}
              onChange={(count) =>
                onChange(sections.map((s) => (s.key === section.key ? { ...s, count } : s)))
              }
            />
          ) : null
        }
      />
    </View>
  );
}
