import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { Platform, ScrollView } from 'react-native';
import type { AdminClass } from '@iris/api-client';

// Feature 010 (T144): the admin week view keeps its 24 px rows but scrolls the slot grid inside
// a window-bounded box, opening at 08:00 (or an hour before the first class).
let mockHeight = 900;
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({ width: 1280, height: mockHeight, scale: 1, fontScale: 1 }),
}));
jest.mock('expo-router', () => ({
  router: { push: jest.fn() },
  Link: ({ children }: { children: unknown }) => children,
}));

import { WeekView } from '../../src/features/planning/week-view';
import { initI18n } from '../../src/i18n';
import { setLanguage } from '../../src/preferences/language';
import type { KeyValueStorage } from '../../src/preferences/storage';

const noStorage: KeyValueStorage = { getItem: () => null, setItem: () => undefined };
const DAYS = [
  '2026-10-19',
  '2026-10-20',
  '2026-10-21',
  '2026-10-22',
  '2026-10-23',
  '2026-10-24',
  '2026-10-25',
];
const NOW = new Date('2026-10-14T08:00:00Z');

// Paris is UTC+2 on these dates.
function klass(id: string, startsAt: string): AdminClass {
  return {
    id,
    title: { fr: `Cours ${id}` },
    teacherId: 'prof-1',
    teacherName: 'Claire',
    startsAt,
    endsAt: new Date(Date.parse(startsAt) + 3_600_000).toISOString(),
    capacity: 10,
    bookedCount: 3,
    availableCount: 7,
    status: 'scheduled',
    version: 1,
    location: 'Salle 1',
    locationId: 'room',
    seriesId: null,
    seriesPosition: null,
    seriesSize: null,
    seriesCustomized: false,
    teacherActive: true,
  };
}

const scrollTo = jest.fn();
beforeEach(async () => {
  await initI18n('fr');
  await setLanguage('fr', noStorage);
  mockHeight = 900;
  scrollTo.mockClear();
  jest.spyOn(ScrollView.prototype, 'scrollTo' as never).mockImplementation(scrollTo as never);
});

async function renderWeek(classes: AdminClass[] = []) {
  return await render(
    <WeekView
      days={DAYS}
      classes={classes}
      timeZone="Europe/Paris"
      onShowDay={() => undefined}
      now={NOW}
    />,
  );
}
const lastOffset = () => scrollTo.mock.calls.at(-1)?.[0] as { y: number; animated: boolean };

describe('WeekView scroll container', () => {
  it('wraps the slot grid in a scroll view bounded by the window height', async () => {
    await renderWeek();
    const scroll = screen.getByTestId('week-scroll');
    const style = Object.assign({}, ...[scroll.props.style].flat(5).filter(Boolean));
    expect(style.height).toBeLessThanOrEqual(900);
    expect(style.height).toBeGreaterThanOrEqual(360);
    expect(screen.getByTestId('week-grid')).toBeTruthy();
  });

  it('never shrinks the box below 360 px', async () => {
    mockHeight = 300;
    await renderWeek();
    const style = Object.assign(
      {},
      ...[screen.getByTestId('week-scroll').props.style].flat(5).filter(Boolean),
    );
    expect(style.height).toBe(360);
  });

  it('opens at 08:00 without an early class', async () => {
    await renderWeek([klass('a', '2026-10-21T12:00:00Z')]); // 14:00
    // (08:00 - 06:00) / 15 min * 24 px
    expect(lastOffset()).toEqual({ y: 192, animated: false });
  });

  it('opens an hour before a 07:00 class', async () => {
    await renderWeek([klass('a', '2026-10-21T05:00:00Z')]); // 07:00 Paris
    expect(lastOffset()).toEqual({ y: 0, animated: false });
  });

  it('opens an hour before a 07:30 class', async () => {
    await renderWeek([klass('a', '2026-10-21T05:30:00Z')]);
    expect(lastOffset()).toEqual({ y: 48, animated: false });
  });

  it('scrolls the focused slot into view when arrow keys move it below the area', async () => {
    jest.replaceProperty(Platform, 'OS', 'web');
    await renderWeek();
    scrollTo.mockClear();
    const grid = screen.getByTestId('week-grid');
    for (let i = 0; i < 24; i += 1) {
      await fireEvent(grid, 'keyDown', { key: 'ArrowDown', preventDefault: () => undefined });
    }
    expect(scrollTo).toHaveBeenCalled();
    expect(lastOffset().animated).toBe(false);
    expect(lastOffset().y).toBeGreaterThan(192);
  });
});
