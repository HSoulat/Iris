/**
 * Plain-language text for vouchers (feature 007, US5; FR-021, FR-023): the discount, the
 * validity, the display status, and the form's preview sentence. Every phrase comes from the
 * `admin.vouchers007.*` translation keys, with amounts and dates through `format.ts`, so no raw
 * value (`not_yet_valid`, `class_booking`, basis points) reaches the screen.
 *
 * Validity dates are calendar days in the studio time zone: the owner's start date is sent as
 * 00:00 and the end date as 23:59:59 of that day in the studio zone, the server compares the
 * instants in that zone (`valid_until <= now` means expired), and rows and the preview show the
 * days in the same zone, so no day shifts.
 */
import { studioWallTimeToInstant, instantToStudioWallTime } from '@iris/api-client';
import type { Voucher, VoucherDisplayStatus, VoucherEligibility } from '@iris/api-client';
import type { TFunction } from 'i18next';

import {
  formatDayMonth,
  formatDayOfMonth,
  formatMoney,
  formatPercent,
  type Language,
} from '../../i18n/format';
import { parseEndDate, parsePercentBasisPoints, parsePriceMinor } from './offer-management';

export const VOUCHER_STATUSES: VoucherDisplayStatus[] = [
  'active',
  'not_yet_valid',
  'expired',
  'used_up',
  'deactivated',
];

/** The server's derived status; older payloads without it fall back to the stored status. */
export function displayStatusOf(voucher: Voucher): VoucherDisplayStatus {
  if (voucher.displayStatus) return voucher.displayStatus;
  if (voucher.status === 'inactive' || voucher.status === 'locked') return 'deactivated';
  return voucher.status === 'expired' ? 'expired' : 'active';
}

/** "15 % off" / "10,00 € off". `value` is basis points for a percentage, minor units otherwise. */
export function describeDiscount(
  type: 'fixed' | 'percentage',
  value: number,
  currency: string | null,
  t: TFunction,
  language: Language,
): string {
  return type === 'percentage'
    ? t('admin.vouchers007.preview.discountPercentage', {
        value: formatPercent(value / 10000, language),
      })
    : t('admin.vouchers007.preview.discountFixed', {
        value: formatMoney(value, currency ?? 'EUR', language),
      });
}

/** "from 1 to 31 March", "from 1 March", "until 31 March"; null without any date. */
export function describeValidity(
  from: string | null | undefined,
  until: string | null | undefined,
  t: TFunction,
  language: Language,
  timeZone: string,
): string | null {
  if (from && until) {
    const sameMonth =
      instantToStudioWallTime(from, timeZone).date.slice(0, 7) ===
      instantToStudioWallTime(until, timeZone).date.slice(0, 7);
    return t('admin.vouchers007.preview.validityRange', {
      from: sameMonth
        ? formatDayOfMonth(from, language, timeZone)
        : formatDayMonth(from, language, timeZone),
      to: formatDayMonth(until, language, timeZone),
    });
  }
  if (from) {
    return t('admin.vouchers007.preview.validityFrom', {
      date: formatDayMonth(from, language, timeZone),
    });
  }
  if (until) {
    return t('admin.vouchers007.preview.validityUntil', {
      date: formatDayMonth(until, language, timeZone),
    });
  }
  return null;
}

/** What the owner has typed into the voucher form. */
export type VoucherDraft = {
  code: string;
  type: 'fixed' | 'percentage';
  value: string;
  eligibility: VoucherEligibility;
  /** YYYY-MM-DD; empty means today. */
  from: string;
  /** YYYY-MM-DD; empty means no end. */
  until: string;
  limit: string;
  /** Empty means the server default. */
  perStudent: string;
};

/** A whole number of at least 1, or null. */
export function parseCount(value: string): number | null {
  return /^\d+$/.test(value.trim()) && Number(value) >= 1 ? Number(value) : null;
}

/** A studio-zone wall time on a typed day, as an instant (a gap hour moves on to the next hour). */
function studioInstant(day: string, time: string, timeZone: string): Date {
  const hour = Number(time.slice(0, 2));
  const at = studioWallTimeToInstant(day, time, timeZone);
  if ('instant' in at) return at.instant;
  const next = String(hour + 1).padStart(2, '0');
  return (studioWallTimeToInstant(day, `${next}:${time.slice(3)}`, timeZone) as { instant: Date })
    .instant;
}

/** The start (00:00) of the typed day in the studio time zone, as an ISO instant; null if invalid. */
export function parseStartDate(value: string, timeZone: string): string | null {
  const end = parseEndDate(value);
  return end ? studioInstant(end.slice(0, 10), '00:00', timeZone).toISOString() : null;
}

/** The end (23:59:59) of the typed day in the studio time zone, as an ISO instant; null if invalid. */
export function parseEndOfDay(value: string, timeZone: string): string | null {
  const end = parseEndDate(value);
  if (!end) return null;
  const last = studioInstant(end.slice(0, 10), '23:59', timeZone);
  return new Date(last.getTime() + 59_000).toISOString();
}

/**
 * The preview sentence: discount and eligibility ("15 % off on classes"), then validity, then
 * limit (with the per-student limit when set), each after a comma. A part whose field is empty or invalid is left out.
 */
export function voucherPreview(
  draft: VoucherDraft,
  t: TFunction,
  language: Language,
  timeZone: string,
  now: Date = new Date(),
): string {
  const head: string[] = [];
  const parts: string[] = [];

  const discount =
    draft.type === 'percentage'
      ? parsePercentBasisPoints(draft.value)
      : parsePriceMinor(draft.value);
  if (discount !== null && discount >= 1) {
    head.push(describeDiscount(draft.type, discount, 'EUR', t, language));
  }

  head.push(t(`admin.vouchers007.preview.eligibility.${draft.eligibility}`));
  parts.push(head.join(' '));

  const start = draft.from.trim() ? parseStartDate(draft.from, timeZone) : null;
  const end = draft.until.trim() ? parseEndOfDay(draft.until, timeZone) : null;
  const startOk = !draft.from.trim() || start !== null;
  const endOk = !draft.until.trim() || end !== null;
  if (startOk && endOk && (start || end)) {
    const validity = describeValidity(start ?? now.toISOString(), end, t, language, timeZone);
    if (validity) parts.push(validity);
  }

  const limit = parseCount(draft.limit);
  if (limit !== null) {
    const perStudent = draft.perStudent.trim() ? parseCount(draft.perStudent) : null;
    const text = t('admin.vouchers007.preview.limit', { count: limit });
    parts.push(
      perStudent !== null
        ? `${text}, ${t('admin.vouchers007.preview.perStudent', { count: perStudent })}`
        : text,
    );
  }
  return parts.join(', ');
}
