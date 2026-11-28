import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { PortalHost } from '@rn-primitives/portal';
import { Alert, Pressable, Text } from 'react-native';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ApiError } from '@iris/api-client';

// Feature 007 (US1, T023): the attendance screen, its list, and its save logic (FR-009 to FR-016c).
// The screen is the default export of app/(admin)/admin/rosters/[classId] (merged list, 012); it reads
// the whole roster (every page) and saves through recordAttendance with the ETag as `ifMatch`.
type Attendee = {
  bookingId: string;
  name: string;
  email: string | null;
  deletedStudent?: boolean;
  studentId?: string;
  attendanceStatus: 'attended' | 'absent' | null;
  bookingStatus: string;
  paymentStatus: string;
};
type Records = Array<{ bookingId: string; status: string }>;
const mockGetRoster = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockContact = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockRecord =
  jest.fn<
    (classId: string, records: Records, options?: { ifMatch?: string }) => Promise<unknown>
  >();
jest.mock('@iris/api-client', () => ({
  ...jest.requireActual<object>('@iris/api-client'),
  createAdminClient: () => ({
    getRosterStudentContact: (...args: unknown[]) => mockContact(...args),
  }),
  createTeacherClient: () => ({
    getRoster: (...args: unknown[]) => mockGetRoster(...args),
    recordAttendance: (classId: string, records: Records, options?: { ifMatch?: string }) =>
      mockRecord(classId, records, options),
  }),
}));
jest.mock('../../src/config/api-base-url', () => ({
  apiBaseUrl: () => 'https://api.example.test',
  MISSING_API_BASE_URL: 'missing',
}));
jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => ({ timeZone: 'Europe/Paris' }),
}));
type BeforeRemove = (event: { preventDefault: () => void; data: { action: unknown } }) => void;
let beforeRemove: BeforeRemove | null = null;
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ classId: 'c1' }),
  useNavigation: () => ({
    addListener: (_name: string, handler: BeforeRemove) => {
      beforeRemove = handler;
      return () => {
        beforeRemove = null;
      };
    },
    dispatch: jest.fn(),
  }),
}));

import { ToastProvider } from '../../src/ui/toast';
import { AttendanceList } from '../../src/features/attendance/attendance-list';
import { useAttendance } from '../../src/features/attendance/use-attendance';
import AttendanceScreen from '../../app/(admin)/admin/rosters/[classId]';
import { initI18n } from '../../src/i18n';
import { setLanguage } from '../../src/preferences/language';
import type { KeyValueStorage } from '../../src/preferences/storage';

// Rows now carry badges and a name button, so the 501-row tests render slower.
jest.setTimeout(20000);

const memory: KeyValueStorage = { getItem: () => null, setItem: () => undefined };

function attendee(id: string, name: string, extra: Partial<Attendee> = {}): Attendee {
  return {
    bookingId: id,
    name,
    email: `${id}@example.test`,
    attendanceStatus: null,
    bookingStatus: 'confirmed',
    paymentStatus: 'not_required',
    ...extra,
  };
}

function roster(
  attendees: Attendee[],
  klass: Partial<Record<string, unknown>> = {},
  etag: string | null = '"1"',
) {
  return {
    classId: 'c1',
    class: {
      id: 'c1',
      title: { fr: 'Yoga du matin', en: 'Morning yoga' },
      startsAt: '2026-11-03T17:30:00Z',
      endsAt: '2026-11-03T18:30:00Z',
      status: 'scheduled',
      attendanceEditableUntil: '2026-11-10T18:30:00Z',
      attendanceOpensAt: '2026-11-03T17:00:00Z',
      readOnlyReason: null,
      ...klass,
    },
    attendees,
    page: { nextCursor: null },
    etag,
  };
}

const BASE = [
  attendee('b1', 'Alice Martin'),
  attendee('b2', 'Bob Durand', { attendanceStatus: 'attended' }),
  attendee('b3', 'Chloe Petit', { attendanceStatus: 'absent' }),
];

const box = (name: string) => screen.getByRole('checkbox', { name });
const press = async (label: string) =>
  fireEvent.press(await screen.findByRole('button', { name: label }));
const open = async (attendees: Attendee[] = BASE, klass = {}, etag: string | null = '"1"') => {
  mockGetRoster.mockResolvedValue(roster(attendees, klass, etag));
  await render(
    <ToastProvider>
      <AttendanceScreen />
    </ToastProvider>,
  );
  await screen.findByText(attendees[0]!.deletedStudent ? 'Former student' : attendees[0]!.name);
};

beforeAll(async () => {
  await initI18n('fr');
});

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  mockGetRoster.mockReset();
  mockRecord.mockReset();
  beforeRemove = null;
  setLanguage('en', memory);
});

describe('Attendance rows', () => {
  it('shows a check box per booking with its saved state in the accessible name', async () => {
    await open();
    expect(box('Alice Martin, Not marked')).toBeTruthy();
    expect(box('Bob Durand, Present')).toBeChecked();
    expect(box('Chloe Petit, Absent')).not.toBeChecked();
    expect(screen.getByText('Not marked')).toBeTruthy();
    expect(screen.getByText('Present')).toBeTruthy();
    expect(screen.getByText('Absent')).toBeTruthy();
    expect(screen.queryByText('Changed')).toBeNull();
  });

  it('shows "Changed" while the box differs from the saved state and the counter follows', async () => {
    await open();
    expect(screen.getByText('1 present of 3')).toBeTruthy();
    await fireEvent.press(box('Alice Martin, Not marked'));
    expect(screen.getByText('2 present of 3')).toBeTruthy();
    expect(screen.getAllByText('Changed')).toHaveLength(1);
    expect(box('Alice Martin, Not marked, changed')).toBeChecked();
    await fireEvent.press(box('Alice Martin, Not marked, changed'));
    expect(screen.queryByText('Changed')).toBeNull();
  });
});

describe('Bulk actions', () => {
  it('ticks and clears at once without a confirmation, only unsaved boxes', async () => {
    await open();
    await press('Tick all');
    expect(screen.getByText('3 present of 3')).toBeTruthy();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await press('Clear all');
    expect(screen.getByText('0 present of 3')).toBeTruthy();
    // Bob was saved as present, so unticking him is a change; Chloe and Alice are not.
    expect(screen.getAllByText('Changed')).toHaveLength(1);
  });

  it('Undo restores the boxes from before the last bulk action', async () => {
    await open();
    await fireEvent.press(box('Alice Martin, Not marked'));
    await press('Tick all');
    expect(screen.getByText('3 present of 3')).toBeTruthy();
    await press('Undo');
    expect(screen.getByText('2 present of 3')).toBeTruthy();
    expect(box('Alice Martin, Not marked, changed')).toBeChecked();
    expect(box('Chloe Petit, Absent')).not.toBeChecked();
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });
});

describe('List content', () => {
  const many = (n: number) =>
    Array.from({ length: n }, (_, i) => attendee(`m${i}`, `Student ${String(i).padStart(2, '0')}`));

  it('shows name search only above 20 bookings', async () => {
    await open(many(20));
    expect(screen.queryByLabelText('Search by name')).toBeNull();
  });

  it('exposes the name search as a search box (input type search on web)', async () => {
    await open(many(21));
    expect(screen.getByLabelText('Search by name').props.inputMode).toBe('search');
  });

  it('filters by name above 20 bookings', async () => {
    await open(many(21));
    await fireEvent.changeText(screen.getByLabelText('Search by name'), 'Student 07');
    expect(screen.getByRole('checkbox', { name: 'Student 07, Not marked' })).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: 'Student 08, Not marked' })).toBeNull();
  });

  it('lists bookings that cannot be marked without a check box, with their reason', async () => {
    await open([
      ...BASE,
      attendee('b4', 'Dana Roux', { bookingStatus: 'pending_payment', paymentStatus: 'pending' }),
      attendee('b5', 'Eli Blanc', { bookingStatus: 'cancelled' }),
    ]);
    expect(screen.getByText('Dana Roux')).toBeTruthy();
    expect(screen.getAllByText('Waiting for payment').length).toBeGreaterThan(0);
    expect(screen.getByText('Eli Blanc')).toBeTruthy();
    expect(screen.getAllByText('Cancelled').length).toBeGreaterThan(0);
    expect(screen.queryByRole('checkbox', { name: /Dana Roux/ })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: /Eli Blanc/ })).toBeNull();
    expect(screen.getByText('1 present of 3')).toBeTruthy();
  });

  it('shows "Former student"', async () => {
    await open([attendee('b1', 'Former student', { deletedStudent: true, email: null })]);
    expect(screen.getByRole('checkbox', { name: 'Former student, Not marked' })).toBeTruthy();
  });
});

describe('Saving', () => {
  const saved = (records: Records, etag: string, extra: object = {}) => ({
    classId: 'c1',
    records: records.map((r) => ({ ...r, recordedAt: '2026-11-03T19:00:00Z' })),
    attended: records.filter((r) => r.status === 'attended').length,
    absent: records.filter((r) => r.status === 'absent').length,
    cleared: 0,
    etag,
    ...extra,
  });

  it('sends only the changed rows with the roster ETag and confirms', async () => {
    await open();
    mockRecord.mockImplementation(async (_id, records) => saved(records, '"2"'));
    await fireEvent.press(box('Alice Martin, Not marked'));
    await fireEvent.press(box('Bob Durand, Present'));
    await press('Save');
    await waitFor(() => expect(mockRecord).toHaveBeenCalledTimes(1));
    expect(mockRecord).toHaveBeenCalledWith(
      'c1',
      [
        { bookingId: 'b1', status: 'attended' },
        { bookingId: 'b2', status: 'absent' },
      ],
      { ifMatch: '"1"' },
    );
    expect(await screen.findByText('1 present, 1 absent.')).toBeTruthy();
    expect(screen.queryByText('Changed')).toBeNull();
  });

  it('records unticked never-marked rows as absent when saving (007 FR-011)', async () => {
    const five = ['Ana', 'Ben', 'Cal', 'Dan', 'Eve'].map((n, i) => attendee(`n${i + 1}`, n));
    await open(five);
    mockRecord.mockImplementation(async (_id, records) => saved(records, '"2"'));
    await fireEvent.press(box('Ana, Not marked'));
    await fireEvent.press(box('Ben, Not marked'));
    await fireEvent.press(box('Cal, Not marked'));
    await press('Save');
    await waitFor(() => expect(mockRecord).toHaveBeenCalledTimes(1));
    expect(mockRecord).toHaveBeenCalledWith(
      'c1',
      [
        { bookingId: 'n1', status: 'attended' },
        { bookingId: 'n2', status: 'attended' },
        { bookingId: 'n3', status: 'attended' },
        { bookingId: 'n4', status: 'absent' },
        { bookingId: 'n5', status: 'absent' },
      ],
      { ifMatch: '"1"' },
    );
    expect(await screen.findByText('3 present, 2 absent.')).toBeTruthy();
  });

  it('sends parts of at most 500, each with the ETag of the previous part', async () => {
    const rows = Array.from({ length: 501 }, (_, i) => attendee(`m${i}`, `Student ${i}`));
    await open(rows);
    mockRecord
      .mockImplementationOnce(async (_id, records) => saved(records, '"2"'))
      .mockImplementationOnce(async (_id, records) => saved(records, '"3"'));
    await press('Tick all');
    await press('Save');
    await waitFor(() => expect(mockRecord).toHaveBeenCalledTimes(2));
    expect(mockRecord.mock.calls[0]?.[1]).toHaveLength(500);
    expect(mockRecord.mock.calls[0]?.[2]).toEqual({ ifMatch: '"1"' });
    expect(mockRecord.mock.calls[1]?.[1]).toHaveLength(1);
    expect(mockRecord.mock.calls[1]?.[2]).toEqual({ ifMatch: '"2"' });
  });

  it('keeps recorded parts on partial failure and retries only the unsent rows', async () => {
    const rows = Array.from({ length: 501 }, (_, i) => attendee(`m${i}`, `Student ${i}`));
    await open(rows);
    mockRecord
      .mockImplementationOnce(async (_id, records) => saved(records, '"2"'))
      .mockRejectedValueOnce(new ApiError('Server error', 500))
      .mockImplementationOnce(async (_id, records) => saved(records, '"3"'));
    await press('Tick all');
    await press('Save');
    expect(
      await screen.findByText('500 recorded, 1 not saved. Press Save to send the rest.'),
    ).toBeTruthy();
    expect(screen.getAllByText('Changed')).toHaveLength(1);
    await press('Save');
    await waitFor(() => expect(mockRecord).toHaveBeenCalledTimes(3));
    expect(mockRecord.mock.calls[2]?.[1]).toEqual([{ bookingId: 'm500', status: 'attended' }]);
    expect(mockRecord.mock.calls[2]?.[2]).toEqual({ ifMatch: '"2"' });
    await waitFor(() => expect(screen.queryByText('Changed')).toBeNull());
  });

  it('reports skipped rows in a message that stays until dismissed', async () => {
    await open([
      attendee('b1', 'Alice Martin'),
      attendee('b2', 'Bob Durand'),
      attendee('b3', 'Cara Lee'),
    ]);
    mockRecord.mockImplementation(async (_id, records) =>
      saved(records.slice(0, 1), '"2"', {
        skipped: [
          { bookingId: 'b3', reason: 'cancelled' },
          { bookingId: 'b2', reason: 'pending_payment' },
        ],
      }),
    );
    await press('Tick all');
    await press('Save');
    expect(await screen.findByText('1 recorded, 2 skipped')).toBeTruthy();
    expect(screen.getByText('Cara Lee: cancelled')).toBeTruthy();
    expect(screen.getByText('Bob Durand: waiting for payment')).toBeTruthy();
    // The skipped rows lose their check box and show their reason.
    expect(screen.queryByRole('checkbox', { name: /Cara Lee/ })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: /Bob Durand/ })).toBeNull();
    expect(screen.getByText('Cancelled')).toBeTruthy();
    expect(screen.getByText('Waiting for payment')).toBeTruthy();
    // Not a 5 s toast: it has a dismiss button and stays until pressed.
    await press('Close this message');
    expect(screen.queryByText('1 recorded, 2 skipped')).toBeNull();
  });

  it('keeps the ticks and offers "Reload list" on a version conflict', async () => {
    await open();
    mockRecord.mockRejectedValue(
      new ApiError('Precondition failed', 412, { code: 'attendance_version_conflict' }),
    );
    await fireEvent.press(box('Alice Martin, Not marked'));
    await press('Save');
    expect(await screen.findByText(/Someone else changed this class's attendance/)).toBeTruthy();
    expect(box('Alice Martin, Not marked, changed')).toBeChecked();
    mockGetRoster.mockResolvedValue(
      roster(
        [attendee('b1', 'Alice Martin', { attendanceStatus: 'absent' }), ...BASE.slice(1)],
        {},
        '"5"',
      ),
    );
    await press('Reload list');
    expect(await screen.findByRole('checkbox', { name: 'Alice Martin, Absent' })).toBeTruthy();
    expect(screen.queryByText(/Someone else changed/)).toBeNull();
  });
});

describe('Owner and read-only', () => {
  const owner = { attendanceEditableUntil: null };

  it('offers "Clear mark" in the row menu to the owner and sends not_marked', async () => {
    await open(BASE, owner);
    mockRecord.mockImplementation(async (_id, records) => ({
      classId: 'c1',
      records: [],
      attended: 0,
      absent: 0,
      cleared: records.length,
      etag: '"2"',
    }));
    await press('Actions for Bob Durand');
    await press('Clear mark');
    await waitFor(() =>
      expect(mockRecord).toHaveBeenCalledWith('c1', [{ bookingId: 'b2', status: 'not_marked' }], {
        ifMatch: '"1"',
      }),
    );
    expect(await screen.findByRole('checkbox', { name: 'Bob Durand, Not marked' })).toBeTruthy();
  });

  it('hides the row menu from a professor', async () => {
    await open();
    expect(screen.queryByRole('button', { name: 'Actions for Bob Durand' })).toBeNull();
    expect(screen.queryByText('Clear mark')).toBeNull();
  });

  it.each([
    ['cancelled', 'Cancelled class'],
    ['not_started', 'Attendance opens at Tuesday 3 November, 6:00 pm'],
    ['window_closed', 'Closed on Tuesday 10 November, 7:30 pm; only the owner can change it now'],
  ])('is read-only for %s with its message in the studio time zone', async (reason, message) => {
    await open(BASE, { readOnlyReason: reason });
    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Tick all' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Clear all' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    // Saved states stay visible as text.
    expect(screen.getByText('Present')).toBeTruthy();
    expect(screen.getByText('Alice Martin')).toBeTruthy();
  });
});

describe('Leaving', () => {
  it('warns only while there are unsaved changes', async () => {
    await open();
    const preventDefault = jest.fn();
    beforeRemove?.({ preventDefault, data: { action: { type: 'GO_BACK' } } });
    expect(preventDefault).not.toHaveBeenCalled();
    await fireEvent.press(box('Alice Martin, Not marked'));
    beforeRemove?.({ preventDefault, data: { action: { type: 'GO_BACK' } } });
    expect(preventDefault).toHaveBeenCalledTimes(1);
  });
});

// Feature 012 (US1, T009/T011): the merged class list. The list is rendered through a small
// harness (the page itself is rewritten in T012) with the hook that feeds it.
function MergedList({ readOnly = false }: { readOnly?: boolean }) {
  const a = useAttendance('c1');
  return (
    <>
      <AttendanceList
        classId="c1"
        rows={a.rows}
        readOnly={readOnly}
        canClear={false}
        onToggle={a.toggle}
        onClear={() => undefined}
      />
      <Pressable accessibilityRole="button" onPress={() => void a.reload()}>
        <Text>Reload now</Text>
      </Pressable>
      <PortalHost />
    </>
  );
}

const MERGED = [
  attendee('b1', 'Alice Martin', { studentId: 's1', paymentStatus: 'paid' }),
  attendee('b2', 'Bob Durand', {
    studentId: 's2',
    attendanceStatus: 'attended',
    bookingStatus: 'attended',
    paymentStatus: 'pass',
  }),
  attendee('b3', 'Chloe Petit', {
    studentId: 's3',
    bookingStatus: 'pending_payment',
    paymentStatus: 'pending',
  }),
  attendee('b4', 'Dan Roy', { studentId: 's4', deletedStudent: true }),
];
const openMerged = async (readOnly = false, attendees = MERGED) => {
  mockGetRoster.mockResolvedValue(roster(attendees));
  await render(<MergedList readOnly={readOnly} />);
  await screen.findByText('Alice Martin');
};

describe('Merged class list', () => {
  it('shows booking and payment labels and the email on each row', async () => {
    await openMerged();
    expect(screen.getByText('Paid')).toBeTruthy();
    expect(screen.getByText('Paid with a pass')).toBeTruthy();
    expect(screen.getByText('Payment pending')).toBeTruthy();
    expect(screen.getAllByText('Waiting for payment').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Confirmed').length).toBeGreaterThan(0);
    expect(screen.getAllByText('No payment required').length).toBeGreaterThan(0);
    expect(screen.getByText('alice@example.test'.replace('alice', 'b1'))).toBeTruthy();
  });

  it('shows no check box and the reason on a pending_payment row', async () => {
    await openMerged();
    expect(screen.queryByRole('checkbox', { name: /Chloe Petit/ })).toBeNull();
    // Booking badge plus the reason text.
    expect(screen.getAllByText('Waiting for payment')).toHaveLength(2);
    expect(screen.getByRole('checkbox', { name: 'Alice Martin, Not marked' })).toBeTruthy();
  });

  it('shows saved presence as text, with no check box, when read-only', async () => {
    await openMerged(true);
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.getByText('Present')).toBeTruthy();
    expect(screen.getAllByText('Not marked').length).toBeGreaterThan(0);
  });

  it('opens the contact sheet when a name is pressed, but not for a former student', async () => {
    mockContact.mockResolvedValue({
      studentId: 's1',
      phone: null,
      address: null,
      birthDate: null,
    });
    await openMerged();
    await fireEvent.press(screen.getByRole('button', { name: 'Alice Martin' }));
    expect(await screen.findByText('Student contact details')).toBeTruthy();
    expect(mockContact.mock.calls[0]!.slice(0, 2)).toEqual(['c1', 's1']);
    expect(screen.queryByRole('button', { name: 'Former student' })).toBeNull();
    expect(screen.getByText('Former student')).toBeTruthy();
  });

  it('reloads at once when nothing is unsaved', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    await openMerged();
    await fireEvent.press(screen.getByRole('button', { name: 'Reload now' }));
    await waitFor(() => expect(mockGetRoster).toHaveBeenCalledTimes(2));
    expect(alert).not.toHaveBeenCalled();
  });

  it('asks before a reload would drop unsaved ticks, and keeps them on "stay"', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation((_m, _b, buttons) => {
      buttons?.find((b) => b.style === 'cancel')?.onPress?.();
    });
    await openMerged();
    await fireEvent.press(screen.getByRole('checkbox', { name: 'Alice Martin, Not marked' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Reload now' }));
    await waitFor(() => expect(alert).toHaveBeenCalled());
    expect(mockGetRoster).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole('checkbox', { name: 'Alice Martin, Not marked, changed' }),
    ).toBeTruthy();
  });

  it('reloads after the user confirms', async () => {
    jest.spyOn(Alert, 'alert').mockImplementation((_m, _b, buttons) => {
      buttons?.find((b) => b.style === 'destructive')?.onPress?.();
    });
    await openMerged();
    await fireEvent.press(screen.getByRole('checkbox', { name: 'Alice Martin, Not marked' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Reload now' }));
    await waitFor(() => expect(mockGetRoster).toHaveBeenCalledTimes(2));
  });
});

describe('Merged class page', () => {
  it('shows the opening time, not the start, above a list that is not open yet', async () => {
    await open(MERGED, { readOnlyReason: 'not_started' });
    // 17:00Z is 6:00 pm in Paris in November; the class itself starts at 6:30 pm.
    expect(screen.getByText('Attendance opens at Tuesday 3 November, 6:00 pm')).toBeTruthy();
    expect(screen.queryByText(/6:30 pm/)).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  it('shows the cancelled banner and saved presence as text', async () => {
    await open(MERGED, { readOnlyReason: 'cancelled', status: 'cancelled' });
    expect(screen.getByText(/cancelled/i, { exact: false })).toBeTruthy();
    expect(screen.getByText('Present')).toBeTruthy();
  });

  it('has a reload action in the toolbar, and keeps no status filter', async () => {
    await open(MERGED);
    expect(screen.queryByLabelText('Status')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Reload' }));
    await waitFor(() => expect(mockGetRoster).toHaveBeenCalledTimes(2));
  });
});
