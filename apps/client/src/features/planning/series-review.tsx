/**
 * The review of a "this and following classes" change or cancellation (feature 004, US4,
 * FR-027/FR-028): every affected date with its booked students, conflicts, and whether an
 * individual change will be replaced. Nothing changes until the person confirms. The confirm
 * button says students will be told when any class in scope is booked.
 */
import type { SeriesChangeProposal } from '@iris/api-client';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { formatShortDate, formatTime } from '../../i18n/format';
import { useLanguage } from '../../preferences/language';
import { Button } from '../../ui/button';
import { Text } from '../../ui/text';

export function SeriesReview({
  proposal,
  timeZone,
  busy,
  onConfirm,
  onDiscard,
}: {
  proposal: SeriesChangeProposal;
  timeZone: string;
  busy: boolean;
  onConfirm: () => void;
  onDiscard: () => void;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const booked = proposal.affectedBookingCount > 0;
  const time = (instant: string) => formatTime(instant, language, timeZone);

  return (
    <View testID="series-review" className="border-warning gap-3 rounded-card border-l-4 p-4" role="status">
      <Text variant="h4">
        {t(proposal.kind === 'cancel' ? 'planning.seriesReview.cancelHeading' : 'planning.seriesReview.heading', {
          count: proposal.items.length,
        })}
      </Text>
      <View role="list" className="gap-2">
        {proposal.items.map((item) => (
          <View role="listitem" key={item.classId} className="gap-0.5">
            <Text className="font-sans-semibold">
              {t('planning.seriesReview.date', {
                date: formatShortDate(item.startsAt, language, timeZone),
                start: time(item.startsAt),
                end: time(item.endsAt),
              })}
            </Text>
            <Text className="text-muted text-sm">{t('planning.seriesReview.booked', { count: item.bookedCount })}</Text>
            {item.customized ? <Text className="text-warning text-sm">{t('planning.seriesReview.customized')}</Text> : null}
            {item.conflicts.length > 0 ? (
              <Text className="text-warning text-sm">{t('planning.form.seriesConflict', { count: item.conflicts.length })}</Text>
            ) : null}
          </View>
        ))}
      </View>
      <View className="flex-row flex-wrap gap-3">
        <Button disabled={busy} onPress={onConfirm} variant={proposal.kind === 'cancel' ? 'destructive' : 'default'}>
          <Text>{t(booked ? 'planning.detail.confirmNotify' : 'planning.seriesReview.confirm')}</Text>
        </Button>
        <Button variant="outline" onPress={onDiscard}>
          <Text>{t('planning.detail.discard')}</Text>
        </Button>
      </View>
    </View>
  );
}
