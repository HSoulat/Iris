import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useCallback, useState } from 'react';
import { Text } from 'react-native';

// Feature 002 (T110, FR-028): cursor pages of 50 with "Load more", server-side search, and the
// roster/attendance screens that must not drop a booking above 50.
const mockRoster = jest.fn<(classId: string, query: Record<string, unknown>) => Promise<unknown>>();
const mockRecord =
  jest.fn<
    (classId: string, records: Array<{ bookingId: string; status: string }>) => Promise<unknown>
  >();
jest.mock('../../src/features/teacher/api', () => {
  const client = {
    getRoster: (classId: string, query: Record<string, unknown>) => mockRoster(classId, query),
    recordAttendance: (classId: string, records: Array<{ bookingId: string; status: string }>) =>
      mockRecord(classId, records),
  };
  const React = jest.requireActual<typeof import('react')>('react');
  return {
    teacherClient: () => client,
    runTeacherCommand: async (command: (c: typeof client) => Promise<unknown>) => command(client),
    useTeacherResource: (load: (c: typeof client, signal: AbortSignal) => Promise<unknown>) => {
      const [state, setState] = React.useState<unknown>({ status: 'loading' });
      const [generation, setGeneration] = React.useState(0);
      React.useEffect(() => {
        const controller = new AbortController();
        load(client, controller.signal).then(
          (data) => setState({ status: 'success', data }),
          (error: Error) => setState({ status: 'error', message: error.message, error }),
        );
        return () => controller.abort();
      }, [load, generation]);
      return { state, reload: () => setGeneration((value) => value + 1) };
    },
  };
});
jest.mock('expo-router', () => ({ useLocalSearchParams: () => ({ classId: 'class-1' }) }));
jest.mock('../../src/features/notifications/use-live-updates', () => ({
  useLiveUpdates: () => undefined,
}));

import { ToastProvider } from '../../src/ui/toast';
import RosterScreen from '../../app/(admin)/admin/rosters/[classId]/index';
import {
  loadAllPages,
  PAGE_SIZE,
  PagedRows,
  StatusFilter,
  SearchBox,
  usePagedList,
  type CursorPage,
} from '../../src/features/admin/paged-list';
import { initI18n } from '../../src/i18n';
import { setLanguage } from '../../src/preferences/language';
import type { KeyValueStorage } from '../../src/preferences/storage';

const memory: KeyValueStorage = { getItem: () => null, setItem: () => undefined };

beforeAll(async () => {
  await initI18n('fr');
  setLanguage('en', memory);
});

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  mockRoster.mockReset();
  mockRecord.mockReset().mockResolvedValue({ classId: 'class-1', records: [] });
});

/** `count` rows starting at `from`, a cursor when more follow. */
function page(from: number, count: number, more: boolean): CursorPage<{ id: string }> {
  return {
    items: Array.from({ length: count }, (_, i) => ({ id: `row-${from + i}` })),
    page: { nextCursor: more ? `after-${from + count - 1}` : null },
  };
}

function Harness({
  fetchPage,
}: {
  fetchPage: (
    cursor: string | undefined,
    q: string | undefined,
  ) => Promise<CursorPage<{ id: string }>>;
}) {
  const [q, setQ] = useState<string | undefined>();
  const paged = usePagedList(
    useCallback((cursor: string | undefined) => fetchPage(cursor, q), [fetchPage, q]),
  );
  return (
    <>
      <SearchBox id="s" label="Search" onSearch={setQ} debounceMs={0} />
      <PagedRows
        paged={paged}
        rowKey={(row) => row.id}
        emptyTitle="Nothing"
        errorKey="admin.content.loadError"
        renderRow={(row) => <Text>{row.id}</Text>}
      />
    </>
  );
}

describe('usePagedList', () => {
  it('shows the first page and loads the next one with the returned cursor', async () => {
    const fetchPage = jest.fn(async (cursor: string | undefined) =>
      cursor ? page(50, 20, false) : page(0, 50, true),
    );
    await render(<Harness fetchPage={fetchPage} />);
    await waitFor(() => expect(screen.getByText('row-49')).toBeTruthy());
    expect(screen.queryByText('row-50')).toBeNull();

    await fireEvent.press(screen.getByText('Load more'));
    await waitFor(() => expect(screen.getByText('row-69')).toBeTruthy());
    expect(fetchPage).toHaveBeenLastCalledWith('after-49', undefined);
    // Earlier rows stay, and no further page is offered.
    expect(screen.getByText('row-0')).toBeTruthy();
    expect(screen.queryByText('Load more')).toBeNull();
  });

  it('offers no "Load more" for a single page', async () => {
    await render(<Harness fetchPage={async () => page(0, 3, false)} />);
    await waitFor(() => expect(screen.getByText('row-2')).toBeTruthy());
    expect(screen.queryByText('Load more')).toBeNull();
  });

  it('starts again from the first page when the search changes', async () => {
    const fetchPage = jest.fn(async (cursor: string | undefined, q: string | undefined) =>
      q ? page(900, 1, false) : cursor ? page(50, 5, false) : page(0, 50, true),
    );
    await render(<Harness fetchPage={fetchPage} />);
    await waitFor(() => expect(screen.getByText('row-0')).toBeTruthy());
    await fireEvent.changeText(screen.getByLabelText('Search'), '  yoga ');
    await waitFor(() => expect(screen.getByText('row-900')).toBeTruthy());
    expect(fetchPage).toHaveBeenLastCalledWith(undefined, 'yoga');
    expect(screen.queryByText('row-0')).toBeNull();
  });

  it('keeps the rows and offers a retry when loading more fails', async () => {
    const fetchPage = jest
      .fn<(cursor: string | undefined) => Promise<CursorPage<{ id: string }>>>()
      .mockResolvedValueOnce(page(0, 2, true))
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(page(2, 1, false));
    await render(<Harness fetchPage={fetchPage} />);
    await waitFor(() => expect(screen.getByText('row-1')).toBeTruthy());
    await fireEvent.press(screen.getByText('Load more'));
    await waitFor(() => expect(screen.getByText(/More results could not be loaded/)).toBeTruthy());
    expect(screen.getByText('row-0')).toBeTruthy();
    await fireEvent.press(screen.getByText('Load more'));
    await waitFor(() => expect(screen.getByText('row-2')).toBeTruthy());
  });

  it('shows the empty state when nothing matches', async () => {
    await render(<Harness fetchPage={async () => page(0, 0, false)} />);
    await waitFor(() => expect(screen.getByText('Nothing')).toBeTruthy());
  });
});

describe('loadAllPages', () => {
  it('follows every cursor to the end', async () => {
    const seen: Array<string | undefined> = [];
    const items = await loadAllPages(async (cursor) => {
      seen.push(cursor);
      return cursor === 'b'
        ? page(100, 5, false)
        : cursor === 'a'
          ? { ...page(50, 50, true), page: { nextCursor: 'b' } }
          : { ...page(0, 50, true), page: { nextCursor: 'a' } };
    }, new AbortController().signal);
    expect(items).toHaveLength(105);
    expect(seen).toEqual([undefined, 'a', 'b']);
  });
});

function attendees(from: number, count: number) {
  return Array.from({ length: count }, (_, i) => ({
    bookingId: `booking-${from + i}`,
    name: `Student ${from + i}`,
    email: `s${from + i}@example.test`,
    bookingStatus: 'confirmed',
    paymentStatus: 'paid',
  }));
}

const ROSTER_CLASS = {
  id: 'class-1',
  title: 'Vinyasa',
  startsAt: '2026-11-03T17:30:00Z',
  endsAt: '2026-11-03T18:30:00Z',
  status: 'scheduled',
  attendanceOpensAt: '2026-11-03T17:00:00Z',
  readOnlyReason: null,
};

describe('Roster screens', () => {
  it('the merged class list asks for pages of 50 and follows the cursor', async () => {
    mockRoster.mockImplementation(async (_classId, query) =>
      query.cursor
        ? {
            classId: 'class-1',
            class: ROSTER_CLASS,
            attendees: attendees(50, 10),
            page: { nextCursor: null },
          }
        : {
            classId: 'class-1',
            class: ROSTER_CLASS,
            attendees: attendees(0, 50),
            page: { nextCursor: 'c1' },
          },
    );
    await render(
      <ToastProvider>
        <RosterScreen />
      </ToastProvider>,
    );
    await waitFor(() => expect(screen.getByText('Student 59')).toBeTruthy());
    // The merged list has no "Load more": it asks for pages of 50 and follows the cursor itself.
    expect(mockRoster).toHaveBeenNthCalledWith(1, 'class-1', {
      cursor: undefined,
      limit: PAGE_SIZE,
    });
    expect(mockRoster).toHaveBeenNthCalledWith(2, 'class-1', { cursor: 'c1', limit: PAGE_SIZE });
    expect(screen.getByText('Student 0')).toBeTruthy();
  });

  it('the merged class list follows nextCursor, so no booking above 50 is dropped', async () => {
    mockRoster.mockImplementation(async (_classId, query) =>
      query.cursor === 'c2'
        ? {
            classId: 'class-1',
            class: ROSTER_CLASS,
            attendees: attendees(100, 20),
            page: { nextCursor: null },
          }
        : query.cursor === 'c1'
          ? {
              classId: 'class-1',
              class: ROSTER_CLASS,
              attendees: attendees(50, 50),
              page: { nextCursor: 'c2' },
            }
          : {
              classId: 'class-1',
              class: ROSTER_CLASS,
              attendees: attendees(0, 50),
              page: { nextCursor: 'c1' },
            },
    );
    await render(
      <ToastProvider>
        <RosterScreen />
      </ToastProvider>,
    );
    await waitFor(() => expect(screen.getByText('Student 119')).toBeTruthy());
    expect(screen.getByText('Student 0')).toBeTruthy();
  });
});

describe('StatusFilter padding (T192)', () => {
  it('pads every status item and keeps it from collapsing to its text', async () => {
    await render(
      <StatusFilter
        id="status"
        label="Status"
        value=""
        options={[
          { value: '', label: 'All' },
          { value: 'draft', label: 'Draft' },
        ]}
        onChange={() => undefined}
      />,
    );
    const item = screen.getByLabelText('Draft');
    const cls = String(item.props.className);
    expect(cls).toContain('px-3');
    expect(cls).toContain('sm:px-3');
    expect(cls).toContain('flex-none');
  });
});
