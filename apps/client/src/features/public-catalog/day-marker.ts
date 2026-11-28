/**
 * The studio-local day of a class and whether it is today or tomorrow (feature 010, T165).
 * `useDayMarker()` returns a function from a studio-local `YYYY-MM-DD` to « Aujourd'hui » /
 * « Demain » (`Today` / `Tomorrow`), or null for any other day. Shared by the home page (the
 * ochre pill) and the class row (its accessible names).
 */
import { useTranslation } from 'react-i18next';
import { shiftDate, studioLocalDate } from '@iris/api-client';

import { usePublicStudio } from './studio-context';

export function useDayMarker() {
  const { t } = useTranslation();
  const { timeZone } = usePublicStudio();
  const today = studioLocalDate(new Date(), timeZone);
  return (day: string) =>
    day === today ? t('home.dayToday') : day === shiftDate(today, 1) ? t('home.dayTomorrow') : null;
}
