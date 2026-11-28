/**
 * Teacher spotlight (feature 010 US7): a strip of selectable round portraits (photo or
 * initials, name below; the current teacher has a primary ring, the others are faded) above the
 * featured teacher (showcase). On phones the strip scrolls sideways. With a single teacher the
 * strip is not shown, only the showcase (T140). Two selection modes: `url` keeps the choice in the
 * `teacher` URL parameter (teachers page, FR-040) and `local` keeps it in component state (home
 * page, no navigation).
 */
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, ScrollView, View } from 'react-native';
import { mediaUrl, type PublicCatalogClient, type TeacherProfile } from '@iris/api-client';

import { apiBaseUrl } from '../../config/api-base-url';
import { useLocalized } from '../../i18n/localized-text';
import { InitialsAvatar } from '../../ui/initials-avatar';
import { useIsWide } from '../../ui/page-header';
import { Photo, photoSources } from '../../ui/photo';
import { Text } from '../../ui/text';
import { cn } from '../../ui/utils';
import { CARD_FOCUS } from './class-card';
import { loadWeek } from './load-week';
import { usePublicStudio } from './studio-context';
import { TeacherShowcase } from './teacher-showcase';
import { classesThisWeekByTeacher, studioWeekWindow } from './teacher-week-count';
import { useCatalogResource } from './use-catalog-resource';

/** Classes this week per teacher id. The count is a nicety: on failure the teachers show with 0. */
export function useTeacherWeekCounts() {
  const { timeZone } = usePublicStudio();
  const loadCounts = useCallback(
    async (client: PublicCatalogClient, signal: AbortSignal) => {
      const { from, to } = studioWeekWindow(new Date(), timeZone);
      try {
        return classesThisWeekByTeacher(
          await loadWeek(client, from, to, signal),
          new Date(),
          timeZone,
        );
      } catch {
        return {} as Record<string, number>;
      }
    },
    [timeZone],
  );
  return useCatalogResource(loadCounts, [loadCounts]);
}

function SelectableTeacher({
  teacher,
  selected,
  onSelect,
}: {
  teacher: TeacherProfile;
  selected: boolean;
  onSelect: () => void;
}) {
  const baseUrl = apiBaseUrl();
  const alt = useLocalized(teacher.photo?.altText ?? { fr: teacher.displayName, en: null });
  const photo = teacher.photo;
  return (
    <Pressable
      testID={`teacher-card-${teacher.teacherId}`}
      accessibilityRole="button"
      accessibilityLabel={teacher.displayName}
      accessibilityState={{ selected }}
      aria-pressed={selected}
      onPress={onSelect}
      className={cn('group min-h-11 w-24 items-center gap-2 rounded-card p-1', CARD_FOCUS)}
    >
      <View
        aria-hidden
        importantForAccessibility="no-hide-descendants"
        className={cn(
          'rounded-full border-2 p-0.5',
          // Dim the avatar only: dimming the name text fails the colour-contrast check.
          selected
            ? 'border-primary'
            : 'border-transparent opacity-70 group-hover:opacity-100 group-focus-visible:opacity-100',
        )}
      >
        {photo && baseUrl ? (
          <Photo
            sources={photoSources((width) => mediaUrl(baseUrl, photo.id, width))}
            alt={alt.text || teacher.displayName}
            aspectRatio={1}
            className="size-16 rounded-full"
          />
        ) : (
          <InitialsAvatar name={teacher.displayName} size="md" />
        )}
      </View>
      <Text
        numberOfLines={2}
        className={cn(
          'text-center text-sm',
          selected ? 'text-ink font-sans-semibold' : 'text-muted',
        )}
      >
        {teacher.displayName}
      </Text>
    </Pressable>
  );
}

export type TeacherSpotlightProps = {
  /** A non-empty list, in the service's order. */
  teachers: TeacherProfile[];
  /** Classes this week per teacher id (missing: 0). */
  counts: Record<string, number> | undefined;
  mode: 'url' | 'local';
};

export function TeacherSpotlight({ teachers, counts, mode }: TeacherSpotlightProps) {
  const { t } = useTranslation();
  const wide = useIsWide();
  const params = useLocalSearchParams<{ teacher?: string }>();
  const [localId, setLocalId] = useState<string | undefined>(undefined);
  const chosen = mode === 'url' ? params.teacher : localId;
  const featured = teachers.find((item) => item.teacherId === chosen) ?? teachers[0];
  if (!featured) return null;
  const showcase = (
    <TeacherShowcase teacher={featured} classesThisWeek={counts?.[featured.teacherId] ?? 0} />
  );
  if (teachers.length === 1) return showcase;
  const items = teachers.map((teacher) => (
    <SelectableTeacher
      key={teacher.teacherId}
      teacher={teacher}
      selected={teacher.teacherId === featured.teacherId}
      onSelect={() =>
        mode === 'url'
          ? router.setParams({ teacher: teacher.teacherId })
          : setLocalId(teacher.teacherId)
      }
    />
  ));
  return (
    <View className="gap-6">
      <View role="group" aria-label={t('teachers.showcase.group')}>
        {wide ? (
          <View className="flex-row flex-wrap gap-3">{items}</View>
        ) : (
          <View>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerClassName="gap-3 pr-8"
            >
              {items}
            </ScrollView>
            {/* Decorative edge fade (stepped, so it works on web and native): tells the visitor the strip scrolls sideways. Static, so no
                reduced-motion concern. */}
            <View
              testID="teacher-strip-fade"
              aria-hidden
              pointerEvents="none"
              importantForAccessibility="no-hide-descendants"
              className="absolute inset-y-0 right-0 flex-row"
            >
              {['opacity-20', 'opacity-40', 'opacity-70', 'opacity-90'].map((step) => (
                <View key={step} className={cn('bg-surface h-full w-2', step)} />
              ))}
            </View>
          </View>
        )}
      </View>
      {showcase}
    </View>
  );
}
