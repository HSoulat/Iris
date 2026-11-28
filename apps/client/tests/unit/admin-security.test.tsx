import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

// Feature 002 (T112, FR-028): the security log filters by event family and by date.
const mockListAudit = jest.fn<(query: Record<string, unknown>) => Promise<unknown>>();
jest.mock('../../src/features/teacher/api', () => ({
  teacherClient: () => ({
    listAuditEvents: (query: Record<string, unknown>) => mockListAudit(query),
  }),
}));
jest.mock('expo-router', () => ({ useNavigation: () => null }));
jest.mock('../../src/features/planning/date-picker', () => {
  const { Pressable, Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    DatePicker: ({
      labelId,
      onChange,
    }: {
      labelId: string;
      onChange: (date: string | null) => void;
    }) => (
      <Pressable
        accessibilityLabel={labelId}
        onPress={() => onChange(labelId === 'audit-from' ? '2026-10-10' : '2026-10-12')}
      >
        <Text>{labelId}</Text>
      </Pressable>
    ),
  };
});

import SecurityScreen, { EVENT_TYPE_PREFIXES } from '../../app/(admin)/admin/security/index';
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
  mockListAudit.mockReset().mockResolvedValue({
    items: [
      {
        id: 'e1',
        eventType: 'finance.report.downloaded',
        occurredAt: '2026-10-11T09:00:00Z',
        requestId: 'r1',
        actorId: null,
        subjectId: null,
      },
    ],
    page: { nextCursor: null },
  });
});

describe('Security log', () => {
  it('offers the finance, support, privacy, agreement and settings families', () => {
    expect(EVENT_TYPE_PREFIXES).toEqual([
      'finance.',
      'support.',
      'privacy.',
      'agreement.',
      'settings.',
    ]);
  });

  it('asks for pages of 50 with no filter first', async () => {
    await render(<SecurityScreen />);
    await waitFor(() => expect(mockListAudit).toHaveBeenCalled());
    expect(mockListAudit).toHaveBeenLastCalledWith({
      eventType: undefined,
      from: undefined,
      to: undefined,
      cursor: undefined,
      limit: 50,
    });
    await waitFor(() => expect(screen.getByText('Security event')).toBeTruthy());
  });

  it('shows the events as a record list with Event and Date columns and no row action', async () => {
    await render(<SecurityScreen />);
    await waitFor(() => expect(screen.getByText('Security event')).toBeTruthy());
    expect(screen.getAllByText('Event').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Date').length).toBeGreaterThan(0);
    expect(screen.queryByTestId('record-actions-cell')).toBeNull();
  });

  it.each(EVENT_TYPE_PREFIXES)('filters by the %s family', async (prefix) => {
    await render(<SecurityScreen />);
    await waitFor(() => expect(mockListAudit).toHaveBeenCalled());
    const name = {
      'finance.': 'Finance',
      'support.': 'Support actions',
      'privacy.': 'Privacy',
      'agreement.': 'Agreement',
      'settings.': 'Settings',
    }[prefix];
    await fireEvent.press(screen.getByLabelText(name));
    await waitFor(() =>
      expect(mockListAudit).toHaveBeenLastCalledWith(
        expect.objectContaining({ eventType: prefix }),
      ),
    );
  });

  it('filters by date: from the start of the first day to the end of the last one', async () => {
    await render(<SecurityScreen />);
    await fireEvent.press(screen.getByLabelText('audit-from'));
    await fireEvent.press(screen.getByLabelText('audit-to'));
    await waitFor(() =>
      expect(mockListAudit).toHaveBeenLastCalledWith(
        expect.objectContaining({
          // Europe/Paris is UTC+2 in October: the studio day starts at 22:00 UTC the day before,
          // and the end is exclusive, at the start of the day after the last one.
          from: '2026-10-09T22:00:00.000Z',
          to: '2026-10-12T22:00:00.000Z',
        }),
      ),
    );
  });
});
