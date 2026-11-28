/**
 * State and saving of the attendance list (feature 007, FR-009 to FR-016c). It loads every roster
 * page (a class can have more than one page of bookings), keeps per row the saved state, the
 * current box and whether it differs ("Changed"), and saves the changed rows in parts of at most
 * 500, each part carrying the version returned by the previous one.
 */
import { ApiError } from '@iris/api-client';
import type { AttendanceMark, RosterAttendee, RosterClass, TeacherClient } from '@iris/api-client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { confirmLeave } from '../admin/form';
import { loadAllPages, PAGE_SIZE } from '../admin/paged-list';
import { runTeacherCommand, useTeacherResource } from '../teacher/api';

/** The server accepts at most this many records in one attendance request. */
export const ATTENDANCE_PART = 500;

export type NotMarkableReason = 'cancelled' | 'pending_payment' | 'unknown';

export interface AttendanceRow {
  bookingId: string;
  studentId: string;
  name: string;
  /** The roster's email line, shown under the name (as the roster showed it). */
  email: string | null;
  bookingStatus: string;
  paymentStatus: string;
  deletedStudent: boolean;
  /** The state on the server; null = never saved. */
  saved: AttendanceMark | null;
  /** The box: ticked = present. */
  checked: boolean;
  markable: boolean;
  reason: NotMarkableReason | null;
}

export type AttendanceNotice =
  | { kind: 'saved'; present: number; absent: number }
  | { kind: 'cleared' }
  | { kind: 'skipped'; recorded: number; items: Array<{ name: string; reason: NotMarkableReason }> }
  | { kind: 'partial'; recorded: number; remaining: number }
  | { kind: 'conflict' }
  | { kind: 'error'; message: string };

interface Loaded {
  klass: RosterClass;
  attendees: RosterAttendee[];
  etag: string | null;
}

const MARKABLE = new Set(['confirmed', 'attended', 'absent']);

function toRow(attendee: RosterAttendee): AttendanceRow {
  const markable = MARKABLE.has(attendee.bookingStatus);
  const reason: NotMarkableReason | null = markable
    ? null
    : attendee.bookingStatus === 'cancelled' || attendee.bookingStatus === 'pending_payment'
      ? attendee.bookingStatus
      : 'unknown';
  return {
    bookingId: attendee.bookingId,
    studentId: attendee.studentId,
    name: attendee.name,
    email: attendee.email ?? null,
    bookingStatus: attendee.bookingStatus,
    paymentStatus: attendee.paymentStatus,
    deletedStudent: attendee.deletedStudent === true,
    saved: attendee.attendanceStatus,
    checked: attendee.attendanceStatus === 'attended',
    markable,
    reason,
  };
}

export const isChanged = (row: AttendanceRow) =>
  row.markable && row.checked !== (row.saved === 'attended');

export function useAttendance(classId: string) {
  const { t } = useTranslation();
  // Every roster page is read, never just the first 50 (the class header and ETag come from page 1).
  const load = useCallback(
    async (client: TeacherClient, signal: AbortSignal): Promise<Loaded> => {
      let first: { klass: RosterClass; etag: string | null } | null = null;
      const attendees = await loadAllPages(async (cursor, abort) => {
        const roster = await client.getRoster(classId, { cursor, limit: PAGE_SIZE }, abort);
        first ??= { klass: roster.class, etag: roster.etag };
        return { items: roster.attendees, page: roster.page };
      }, signal);
      const head = first as { klass: RosterClass; etag: string | null } | null;
      if (!head) throw new Error('The roster is empty.');
      return { klass: head.klass, attendees, etag: head.etag };
    },
    [classId],
  );
  const { state, reload: reloadNow } = useTeacherResource(load);
  const [rows, setRows] = useState<AttendanceRow[]>([]);
  const [version, setVersion] = useState<string | null>(null);
  const [undo, setUndo] = useState<Record<string, boolean> | null>(null);
  const [notice, setNotice] = useState<AttendanceNotice | null>(null);
  const [saving, setSaving] = useState(false);

  const data = state.status === 'success' ? state.data : null;
  useEffect(() => {
    if (!data) return;
    setRows(data.attendees.map(toRow));
    setVersion(data.etag);
    setUndo(null);
    setNotice(null);
  }, [data]);

  const changedCount = rows.filter(isChanged).length;
  // A reload drops the ticks, so ask first when there are unsaved ones (007 FR-013). After a
  // version conflict the reload is the user's own choice and needs no second question.
  const reload = useCallback(async () => {
    if (changedCount > 0 && notice?.kind !== 'conflict') {
      const leave = await confirmLeave(
        t('admin.form.unsavedChanges'),
        t('admin.form.leave'),
        t('admin.form.stay'),
      );
      if (!leave) return;
    }
    reloadNow();
  }, [changedCount, notice, reloadNow, t]);

  const toggle = useCallback((bookingId: string) => {
    setNotice((current) => (current?.kind === 'skipped' ? current : null));
    setRows((all) =>
      all.map((row) => (row.bookingId === bookingId ? { ...row, checked: !row.checked } : row)),
    );
  }, []);

  /** Tick or clear every markable box at once; Undo restores the boxes from before. */
  const setAll = (checked: boolean) => {
    setUndo(Object.fromEntries(rows.map((row) => [row.bookingId, row.checked])));
    setRows(rows.map((row) => (row.markable ? { ...row, checked } : row)));
  };

  const undoBulk = () => {
    if (!undo) return;
    setRows(rows.map((row) => ({ ...row, checked: undo[row.bookingId] ?? row.checked })));
    setUndo(null);
  };

  /** The notice for a failed request; `recorded`/`remaining` count the parts already saved. */
  const failure = useCallback(
    (message: string, error: unknown, recorded: number, remaining: number): AttendanceNotice => {
      if (error instanceof ApiError && error.code === 'attendance_version_conflict') {
        return { kind: 'conflict' };
      }
      if (recorded > 0) return { kind: 'partial', recorded, remaining };
      if (error instanceof ApiError && error.code) {
        const key = `admin.attendance.errors.${error.code}`;
        return { kind: 'error', message: t(key, { defaultValue: message }) };
      }
      return { kind: 'error', message: message || t('admin.attendance.saveError') };
    },
    [t],
  );

  const save = useCallback(async () => {
    const changed = rows.filter(isChanged);
    if (changed.length === 0 || saving) return;
    // 007 FR-011: unticked bookings with no mark yet are recorded as absent in the same save.
    const toSend = rows.filter((row) => isChanged(row) || (row.markable && !row.saved));
    setSaving(true);
    setNotice(null);
    let current = version;
    let present = 0;
    let absent = 0;
    let processed = 0;
    const skipped: Array<{ name: string; reason: NotMarkableReason }> = [];
    let next: AttendanceNotice | null = null;
    for (let start = 0; start < toSend.length; start += ATTENDANCE_PART) {
      const part = toSend.slice(start, start + ATTENDANCE_PART);
      const records = part.map((row) => ({
        bookingId: row.bookingId,
        status: (row.checked ? 'attended' : 'absent') as AttendanceMark,
      }));
      let failed: { message: string; error: unknown } | null = null;
      const ifMatch = current;
      const result = await runTeacherCommand(
        (client) => client.recordAttendance(classId, records, ifMatch ? { ifMatch } : {}),
        (message, error) => {
          failed = { message, error };
        },
      );
      if (!result) {
        const f = failed as { message: string; error: unknown } | null;
        next = failure(f?.message ?? '', f?.error, processed, toSend.length - processed);
        break;
      }
      current = result.etag ?? current;
      const skippedReasons = new Map<string, NotMarkableReason>(
        (result.skipped ?? []).map((entry) => [
          entry.bookingId,
          entry.reason === 'cancelled' || entry.reason === 'pending_payment'
            ? entry.reason
            : 'unknown',
        ]),
      );
      for (const row of part) {
        const reason = skippedReasons.get(row.bookingId);
        if (reason) skipped.push({ name: row.name, reason });
        else if (row.checked) present += 1;
        else absent += 1;
      }
      processed += part.length;
      const status = new Map(records.map((record) => [record.bookingId, record.status]));
      setRows((all) =>
        all.map((row) => {
          const reason = skippedReasons.get(row.bookingId);
          if (reason) return { ...row, markable: false, reason };
          const saved = status.get(row.bookingId);
          return saved ? { ...row, saved, checked: saved === 'attended' } : row;
        }),
      );
      setVersion(current);
    }
    setUndo(null);
    setSaving(false);
    if (next) setNotice(next);
    else if (skipped.length > 0) {
      setNotice({ kind: 'skipped', recorded: present + absent, items: skipped });
    } else setNotice({ kind: 'saved', present, absent });
  }, [rows, saving, version, classId, failure]);

  /** Owner only: set a saved row back to "Not marked" (sent as `not_marked`). */
  const clearMark = useCallback(
    async (bookingId: string) => {
      setNotice(null);
      let failed: { message: string; error: unknown } | null = null;
      const ifMatch = version;
      const result = await runTeacherCommand(
        (client) =>
          client.recordAttendance(
            classId,
            [{ bookingId, status: 'not_marked' }],
            ifMatch ? { ifMatch } : {},
          ),
        (message, error) => {
          failed = { message, error };
        },
      );
      if (!result) {
        const f = failed as { message: string; error: unknown } | null;
        setNotice(failure(f?.message ?? '', f?.error, 0, 0));
        return;
      }
      setVersion(result.etag ?? version);
      setRows((all) =>
        all.map((row) =>
          row.bookingId === bookingId ? { ...row, saved: null, checked: false } : row,
        ),
      );
      setNotice({ kind: 'cleared' });
    },
    [classId, version, failure],
  );

  const markable = useMemo(() => rows.filter((row) => row.markable), [rows]);
  return {
    state,
    reload,
    klass: data?.klass ?? null,
    /** When attendance opens (30 minutes before the start); null until loaded. */
    attendanceOpensAt: data?.klass.attendanceOpensAt ?? null,
    rows,
    present: markable.filter((row) => row.checked).length,
    total: markable.length,
    changedCount,
    canUndo: undo !== null,
    notice,
    saving,
    toggle,
    tickAll: () => setAll(true),
    clearAll: () => setAll(false),
    undo: undoBulk,
    save,
    clearMark,
    dismissNotice: () => setNotice(null),
  };
}
