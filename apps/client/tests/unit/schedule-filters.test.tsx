import { afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { View } from 'react-native';
import { PortalHost } from '@rn-primitives/portal';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

// Feature 010 US4 (T036): the compact schedule filters. The router is an in-memory fake; the
// component reads the filters from the URL parameters and writes them back there.
const mockSetParams = jest.fn();
let mockParams: Record<string, string> = {};

jest.mock('expo-router', () => ({
  router: { setParams: (p: unknown) => mockSetParams(p) },
  useLocalSearchParams: () => mockParams,
}));

let mockWide = true;
jest.mock('../../src/ui/popover', () => jest.requireActual('./support/fake-popover'));
jest.mock('../../src/ui/page-header', () => ({ useIsWide: () => mockWide }));

import { initI18n } from '../../src/i18n';
import { ScheduleFilters } from '../../src/features/public-catalog/schedule-filters';

const levels = [
  { id: 'l1', name: { fr: 'Débutant', en: 'Beginner' } },
  { id: 'l2', name: { fr: 'Avancé', en: null } },
];
const teachers: [string, string][] = [
  ['t1', 'Ada'],
  ['t2', 'Bruno'],
];

const isChecked = (testID: string) =>
  screen.getByTestId(testID).props.accessibilityState.checked as boolean;

async function renderFilters() {
  return await render(
    <>
      <ScheduleFilters levels={levels} teachers={teachers} />
      <PortalHost />
    </>,
  );
}

const openPanel = async () => await fireEvent.press(screen.getByTestId('schedule-filters-button'));
const nameOf = (id: string) =>
  screen.getByTestId(id).props.accessibilityLabel ?? screen.getByTestId(id).props['aria-label'];

describe('ScheduleFilters', () => {
  beforeAll(async () => {
    await initI18n('en');
  });

  beforeEach(() => {
    mockSetParams.mockClear();
    mockParams = {};
    mockWide = true;
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it('shows the four time choices as one single-select group, with All selected by default', async () => {
    await renderFilters();
    await openPanel();
    for (const value of ['all', 'morning', 'afternoon', 'evening']) {
      expect(screen.getByTestId(`filter-time-${value}`)).toBeTruthy();
    }
    expect(isChecked('filter-time-all')).toBe(true);
    expect(isChecked('filter-time-morning')).toBe(false);
  });

  it('fills the selected chip with primary (T179)', async () => {
    mockParams = { time: 'morning' };
    await renderFilters();
    await openPanel();
    expect(String(screen.getByTestId('filter-time-morning').props.className)).toContain(
      'bg-primary',
    );
    expect(String(screen.getByTestId('filter-time-all').props.className)).not.toContain(
      'bg-primary',
    );
  });

  it('reads the initial values from the URL', async () => {
    mockParams = { time: 'evening', level: 'l1', teacher: 't2' };
    await renderFilters();
    await openPanel();
    expect(isChecked('filter-time-evening')).toBe(true);
    expect(isChecked('filter-time-all')).toBe(false);
    expect(screen.getByTestId('filter-level')).toBeTruthy();
    expect(screen.getByText('Bruno')).toBeTruthy();
  });

  it('ignores an unknown time value', async () => {
    mockParams = { time: 'midnight' };
    await renderFilters();
    await openPanel();
    expect(isChecked('filter-time-all')).toBe(true);
  });

  it('writes the chosen time to the URL, and All removes it', async () => {
    mockParams = { time: 'morning' };
    await renderFilters();
    await openPanel();
    await fireEvent.press(screen.getByTestId('filter-time-afternoon'));
    expect(mockSetParams).toHaveBeenLastCalledWith({ time: 'afternoon' });
    await fireEvent.press(screen.getByTestId('filter-time-all'));
    expect(mockSetParams).toHaveBeenLastCalledWith({ time: undefined });
  });

  it('renders the level and teacher selects', async () => {
    await renderFilters();
    await openPanel();
    expect(screen.getByTestId('filter-level')).toBeTruthy();
    expect(screen.getByTestId('filter-teacher')).toBeTruthy();
  });

  it('clears time, level and teacher only, keeping week and day', async () => {
    mockParams = { week: '2026-11-02', day: '2026-11-04', time: 'evening', level: 'l1' };
    await renderFilters();
    await fireEvent.press(screen.getByTestId('filter-clear'));
    expect(mockSetParams).toHaveBeenCalledTimes(1);
    expect(mockSetParams).toHaveBeenCalledWith({
      time: undefined,
      level: undefined,
      teacher: undefined,
    });
  });

  it('hides the clear button while no filter is active', async () => {
    await renderFilters();
    expect(screen.queryByTestId('filter-clear')).toBeNull();
  });

  it('shows a Filters button with no count, no summary and no clear while nothing is set', async () => {
    await renderFilters();
    expect(nameOf('schedule-filters-button')).toBe('Filters');
    expect(screen.queryByTestId('schedule-filters-summary')).toBeNull();
    expect(screen.queryByTestId('filter-clear')).toBeNull();
  });

  it('shows the active count on the button and in its accessible name', async () => {
    mockParams = { time: 'evening', level: 'l1' };
    await renderFilters();
    expect(screen.getByText('Filters · 2')).toBeTruthy();
    expect(nameOf('schedule-filters-button')).toBe('Filters (2)');
  });

  it('summarises the active filters on one muted line', async () => {
    mockParams = { time: 'morning', level: 'l1', teacher: 't2' };
    await renderFilters();
    expect(screen.getByTestId('schedule-filters-summary')).toHaveTextContent(
      'Morning · Beginner · Bruno',
    );
    expect(screen.getByText('Filters · 3')).toBeTruthy();
  });

  it('keeps the filter panel closed until the button is pressed', async () => {
    await renderFilters();
    expect(screen.queryByTestId('schedule-filters-panel')).toBeNull();
    expect(screen.getByTestId('schedule-filters-button').props.accessibilityState.expanded).toBe(
      false,
    );
    await openPanel();
    expect(screen.getByTestId('schedule-filters-panel')).toBeTruthy();
    expect(screen.getByTestId('filter-time-all')).toBeTruthy();
  });

  it('clears the three filters and hides the summary once the URL no longer has them', async () => {
    mockParams = { time: 'evening', level: 'l1' };
    const view = await renderFilters();
    await fireEvent.press(screen.getByTestId('filter-clear'));
    expect(mockSetParams).toHaveBeenCalledWith({
      time: undefined,
      level: undefined,
      teacher: undefined,
    });
    mockParams = {};
    await view.rerender(
      <>
        <ScheduleFilters levels={levels} teachers={teachers} />
        <PortalHost />
      </>,
    );
    expect(screen.queryByTestId('schedule-filters-summary')).toBeNull();
    expect(screen.queryByTestId('filter-clear')).toBeNull();
  });

  it('closes the panel with the close button and gives the focus back to the button', async () => {
    await renderFilters();
    const focus = jest.spyOn(View.prototype, 'focus').mockImplementation(() => undefined);
    await openPanel();
    await fireEvent.press(screen.getByTestId('schedule-filters-close'));
    await act(async () => {
      jest.runAllTimers();
    });
    expect(screen.queryByTestId('schedule-filters-panel')).toBeNull();
    expect(focus).toHaveBeenCalled();
  });

  describe('on a phone (below 768 px)', () => {
    beforeEach(() => {
      mockWide = false;
    });

    it('opens the same controls in a sheet', async () => {
      await renderFilters();
      expect(screen.queryByTestId('filter-time-all')).toBeNull();
      await openPanel();
      expect(screen.getByTestId('schedule-filters-panel')).toBeTruthy();
      expect(screen.getByTestId('filter-time-all')).toBeTruthy();
      expect(screen.getByTestId('filter-level')).toBeTruthy();
      expect(screen.getByTestId('filter-teacher')).toBeTruthy();
    });

    it('keeps the summary and Clear reachable while the sheet is closed', async () => {
      mockParams = { time: 'evening' };
      await renderFilters();
      expect(screen.getByTestId('schedule-filters-summary')).toHaveTextContent('Evening');
      await fireEvent.press(screen.getByTestId('filter-clear'));
      expect(mockSetParams).toHaveBeenCalledWith({
        time: undefined,
        level: undefined,
        teacher: undefined,
      });
    });

    it('writes a chosen time from the sheet to the URL', async () => {
      await renderFilters();
      await openPanel();
      await fireEvent.press(screen.getByTestId('filter-time-morning'));
      expect(mockSetParams).toHaveBeenLastCalledWith({ time: 'morning' });
    });
  });
});
