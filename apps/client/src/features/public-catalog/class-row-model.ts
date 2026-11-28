import type { ClassSession, LocalizedText, Media } from '@iris/api-client';

import { isNearlyFull } from '../../ui/availability-badge';

/** Availability tone of a schedule row (FR-010). */
export type ClassRowTone = 'normal' | 'few' | 'full' | 'cancelled';

/** The tone of a class from its spots and status (FR-010); shared by the row and the class page. */
export function rowToneOf({
  available,
  capacity,
  cancelled = false,
}: {
  available: number;
  capacity: number;
  cancelled?: boolean;
}): ClassRowTone {
  if (cancelled) return 'cancelled';
  if (available <= 0) return 'full';
  if (isNearlyFull(available, capacity)) return 'few';
  return 'normal';
}

export interface ClassRowModel {
  tone: ClassRowTone;
  durationMinutes: number;
  available: number;
  capacity: number;
  level: LocalizedText | null;
  teacherId: string;
  teacherName: string;
  /** Public photo of the teacher, `undefined` when none (the row shows initials). */
  photo: Media | undefined;
}

/**
 * Derive what a schedule row shows from a class and the `teacherId -> photo` map built from the
 * teacher profiles. The tone is `cancelled` for a cancelled class, `full` at 0 spots, `few` only when
 * really nearly full (`isNearlyFull`, T148), otherwise `normal` (a neutral count).
 */
export function classRowModel(
  item: ClassSession,
  photos: ReadonlyMap<string, Media | null>,
): ClassRowModel {
  const available = item.availableCount;
  const tone = rowToneOf({
    available,
    capacity: item.capacity,
    cancelled: item.status === 'cancelled',
  });
  return {
    tone,
    durationMinutes: Math.round((Date.parse(item.endsAt) - Date.parse(item.startsAt)) / 60_000),
    available,
    capacity: item.capacity,
    level: item.level?.name ?? null,
    teacherId: item.teacherId,
    teacherName: item.teacherName,
    photo: photos.get(item.teacherId) ?? undefined,
  };
}
