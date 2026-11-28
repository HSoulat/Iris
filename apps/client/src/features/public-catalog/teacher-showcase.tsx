/**
 * The featured teacher of the teachers page (feature 010 US7, FR-039, FR-041, FR-042): a large
 * photo (or initials panel) with the name over a dark band, the full bio, the number of
 * classes in the current studio week, and "View sessions" (the schedule filtered on them).
 * Stacks photo (4:3, cropped toward the top so faces stay in frame, FR-041a), name, bio and link on phones; photo and text sit side by side from 768 px.
 */
import { Link } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import { mediaUrl, type TeacherProfile } from '@iris/api-client';

import { apiBaseUrl } from '../../config/api-base-url';
import { LocalizedText, useLocalized } from '../../i18n/localized-text';
import { initialsOf } from '../../ui/initials-avatar';
import { LinkPressable } from '../../ui/link-pressable';
import { Photo, photoSources, PHOTO_WIDTHS } from '../../ui/photo';
import { useIsWide } from '../../ui/page-header';
import { Text } from '../../ui/text';
import { cn } from '../../ui/utils';
import { CARD_FOCUS } from './class-card';

export function TeacherShowcase({
  teacher,
  classesThisWeek,
}: {
  teacher: TeacherProfile;
  classesThisWeek: number;
}) {
  const { t } = useTranslation();
  const wide = useIsWide();
  const baseUrl = apiBaseUrl();
  const alt = useLocalized(teacher.photo?.altText ?? { fr: teacher.displayName, en: null });
  const photo = teacher.photo;
  const aspectRatio = wide ? 3 / 4 : 4 / 3;
  const largest = PHOTO_WIDTHS[PHOTO_WIDTHS.length - 1];
  return (
    <View
      role="region"
      aria-label={teacher.displayName}
      testID="teacher-showcase"
      className={cn('gap-4', wide ? 'flex-row items-start justify-center gap-8' : '')}
    >
      <View className={cn('relative', wide ? 'w-5/12' : 'w-full')}>
        {photo && baseUrl ? (
          <Photo
            sources={photoSources((width) => mediaUrl(baseUrl, photo.id, width)).filter(
              (source) => source.width === largest,
            )}
            alt={alt.text || teacher.displayName}
            aspectRatio={aspectRatio}
            contentPosition={{ top: 0, left: '50%' }}
            priority="high"
          />
        ) : (
          <View
            testID="teacher-showcase-initials"
            role="img"
            accessible
            accessibilityLabel={teacher.displayName}
            style={{ aspectRatio }}
            className="bg-card border-divider w-full items-center justify-center rounded-card border"
          >
            <Text className="font-display text-ink text-6xl">
              {initialsOf(teacher.displayName)}
            </Text>
          </View>
        )}
        {/* Dark band from the footer tokens keeps the name at 4.5:1 over any photo. */}
        <View className="bg-footer-bg/85 absolute inset-x-0 bottom-0 rounded-b-card px-4 py-3">
          <Text role="heading" aria-level={3} className="font-display text-footer-ink text-2xl">
            {teacher.displayName}
          </Text>
        </View>
      </View>
      <View
        testID="teacher-showcase-text"
        className={cn('gap-4', wide ? 'max-w-xl flex-1 self-center' : 'w-full')}
      >
        {teacher.bio.fr ? <LocalizedText value={teacher.bio} /> : null}
        <Text numeric className="text-ink font-sans-semibold">
          {t('teachers.showcase.classesThisWeek', { count: classesThisWeek })}
        </Text>
        <Link href={{ pathname: '/schedule', params: { teacher: teacher.teacherId } }} asChild>
          <LinkPressable
            testID="teacher-showcase-sessions"
            accessibilityLabel={t('teachers.showcase.viewSessions')}
            accessibilityRole="link"
            className={cn('min-h-11 justify-center self-start', CARD_FOCUS)}
          >
            <Text className="text-primary font-sans-semibold">
              {t('teachers.showcase.viewSessions')} →
            </Text>
          </LinkPressable>
        </Link>
      </View>
      <Text
        testID="teacher-showcase-live"
        accessibilityLiveRegion="polite"
        aria-live="polite"
        className="sr-only"
      >
        {t('teachers.showcase.showing', { name: teacher.displayName })}
      </Text>
    </View>
  );
}
