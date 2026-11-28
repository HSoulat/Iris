/**
 * Class availability, the same component everywhere a class is shown (FR-013,
 * ui-contract § Public and student routes): "N places left", "Almost full", "Full, join waitlist",
 * or "Cancelled". "Almost full" (scarcity) is shown only when a class is really nearly full:
 * `remaining < capacity` and `remaining <= max(1, ceil(capacity * 0.2))`; a 2-place class with no
 * booking reads a plain count (T148).
 */
import CalendarX from 'lucide-react-native/icons/calendar-x';
import Hourglass from 'lucide-react-native/icons/hourglass';
import ListOrdered from 'lucide-react-native/icons/list-ordered';
import Users from 'lucide-react-native/icons/users';
import { useTranslation } from 'react-i18next';

import type { ClassRowTone } from '../features/public-catalog/class-row-model';
import { StatusBadge, type StatusTone } from './status-badge';

export type Availability = 'available' | 'almost_full' | 'full' | 'cancelled';

export const ALMOST_FULL_SHARE = 0.2;

/** Whether `remaining` of `capacity` places is scarce enough to say so (shared by both badges). */
export function isNearlyFull(remaining: number, capacity: number): boolean {
  return (
    remaining > 0 &&
    remaining < capacity &&
    remaining <= Math.max(1, Math.ceil(capacity * ALMOST_FULL_SHARE))
  );
}

export function availabilityOf({
  remaining,
  capacity,
  cancelled = false,
}: {
  remaining: number;
  capacity: number;
  cancelled?: boolean;
}): Availability {
  if (cancelled) return 'cancelled';
  if (remaining <= 0) return 'full';
  if (isNearlyFull(remaining, capacity)) return 'almost_full';
  return 'available';
}

const LOOK: Record<Availability, { tone: StatusTone; icon: typeof Users }> = {
  available: { tone: 'success', icon: Users },
  almost_full: { tone: 'accent', icon: Hourglass },
  full: { tone: 'warning', icon: ListOrdered },
  cancelled: { tone: 'danger', icon: CalendarX },
};

export function AvailabilityBadge({
  remaining,
  capacity,
  cancelled,
  className,
}: {
  remaining: number;
  capacity: number;
  cancelled?: boolean;
  className?: string;
}) {
  const { t } = useTranslation();
  const availability = availabilityOf({ remaining, capacity, cancelled });
  const look = LOOK[availability];
  return (
    <StatusBadge
      tone={look.tone}
      icon={look.icon}
      label={t(`availability.${availability}`, { count: remaining })}
      className={className}
    />
  );
}

const SCHEDULE_LOOK: Record<
  ClassRowTone,
  { tone: StatusTone; icon: typeof Users | null; key: string }
> = {
  normal: { tone: 'neutral', icon: null, key: 'schedule.row.spotsLeft' },
  few: { tone: 'accent', icon: Hourglass, key: 'schedule.row.fewSpots' },
  full: { tone: 'warning', icon: ListOrdered, key: 'schedule.row.full' },
  cancelled: { tone: 'danger', icon: CalendarX, key: 'availability.cancelled' },
};

/**
 * The availability badge of the schedule row and the class page (FR-009, FR-010): one definition
 * of tone, icon and wording per `ClassRowTone` (0 full, nearly full few, cancelled, else a neutral count), so
 * both places read the same. Get the tone from `rowToneOf`.
 */
export function ScheduleAvailabilityBadge({
  tone,
  count,
  className,
  testID,
}: {
  tone: ClassRowTone;
  count: number;
  className?: string;
  testID?: string;
}) {
  const { t } = useTranslation();
  const look = SCHEDULE_LOOK[tone];
  return (
    <StatusBadge
      tone={look.tone}
      icon={look.icon ?? undefined}
      label={t(look.key, { count })}
      className={className}
      testID={testID}
    />
  );
}
