/**
 * Period selector shared by Finance & reports and Adjustments (feature 002, T092): this week,
 * this month, or a custom range, always in studio-local dates (FR-068). It reports the chosen
 * period, or null while a custom range is not applied. It starts on the month unless
 * `initialKind` says otherwise (the bookings page opens on the week, feature 010 T184).
 */
import {
  studioLocalDate,
  studioPeriod,
  type PeriodKind,
  type StudioPeriod,
} from '@iris/api-client';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { formatWeekRange } from '../../i18n/format';
import { useLanguage } from '../../preferences/language';
import { Button } from '../../ui/button';
import { Label } from '../../ui/label';
import { Text } from '../../ui/text';
import { DatePicker } from '../planning/date-picker';
import { usePublicStudio } from '../public-catalog/studio-context';

export function PeriodSelector({
  idPrefix,
  onChange,
  initialKind = 'month',
}: {
  idPrefix: string;
  initialKind?: 'week' | 'month';
  onChange: (period: StudioPeriod | null) => void;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const { timeZone } = usePublicStudio();
  const today = studioLocalDate(new Date(), timeZone);
  const [kind, setKind] = useState<PeriodKind>(initialKind);
  const [from, setFrom] = useState<string | null>(null);
  const [to, setTo] = useState<string | null>(null);
  const [applied, setApplied] = useState<StudioPeriod | null>(null);
  const [rangeError, setRangeError] = useState(false);

  const preset = useMemo(
    () => (kind === 'custom' ? null : studioPeriod(kind, new Date(), timeZone)),
    [kind, timeZone],
  );
  const period = kind === 'custom' ? applied : preset;
  useEffect(() => {
    onChange(period);
    // Keyed on the dates, so a re-created but equal period does not notify again.
  }, [period?.fromDate, period?.toDate]);

  const applyCustom = () => {
    try {
      if (!from || !to) throw new RangeError('incomplete');
      setApplied(studioPeriod('custom', new Date(), timeZone, { fromDate: from, toDate: to }));
      setRangeError(false);
    } catch {
      setRangeError(true);
    }
  };

  const options: Array<{ kind: PeriodKind; label: string }> = [
    { kind: 'week', label: t('admin.overview.period.week') },
    { kind: 'month', label: t('admin.overview.period.month') },
    { kind: 'custom', label: t('admin.overview.period.custom') },
  ];

  return (
    <View className="gap-3">
      <View
        role="group"
        aria-label={t('admin.overview.period.label')}
        className="flex-row flex-wrap gap-2"
      >
        {options.map((option) => (
          <Button
            key={option.kind}
            variant={kind === option.kind ? 'default' : 'outline'}
            aria-pressed={kind === option.kind}
            onPress={() => setKind(option.kind)}
          >
            <Text>{option.label}</Text>
          </Button>
        ))}
      </View>
      {kind === 'custom' ? (
        <View className="gap-3">
          <View className="flex-row flex-wrap items-end gap-3">
            <View className="gap-1">
              <Label nativeID={`${idPrefix}-from`}>{t('admin.overview.period.from')}</Label>
              <DatePicker
                value={from}
                onChange={setFrom}
                today={today}
                labelId={`${idPrefix}-from`}
              />
            </View>
            <View className="gap-1">
              <Label nativeID={`${idPrefix}-to`}>{t('admin.overview.period.to')}</Label>
              <DatePicker value={to} onChange={setTo} today={today} labelId={`${idPrefix}-to`} />
            </View>
            <Button onPress={applyCustom}>
              <Text>{t('admin.overview.period.apply')}</Text>
            </Button>
          </View>
          {rangeError ? (
            <Text role="alert" className="text-danger">
              {t('admin.overview.period.invalid')}
            </Text>
          ) : null}
        </View>
      ) : null}
      {period ? (
        <Text variant="muted">{formatWeekRange(period.fromDate, period.toDate, language)}</Text>
      ) : null}
    </View>
  );
}
