import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { render, screen } from '@testing-library/react-native';

// Feature 010 (T184): the bookings admin page opens on the current studio-local week; the
// shared PeriodSelector still starts on the month unless told otherwise.
const mockList = jest.fn<(params: unknown) => Promise<{ items: unknown[] }>>(async () => ({
  items: [],
}));
jest.mock('../../src/features/teacher/api', () => ({
  teacherClient: () => ({ listPlanningClasses: mockList }),
}));
jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => ({ timeZone: 'Europe/Paris', currency: 'EUR' }),
}));

import { shiftDate, startOfStudioDay, studioPeriod } from '@iris/api-client';

import { BookingsAdminScreen } from '../../src/features/bookings-admin/bookings-screen';
import { PeriodSelector } from '../../src/features/finance/period-selector';
import { initI18n } from '../../src/i18n';

beforeAll(async () => {
  await initI18n('en');
});
beforeEach(() => mockList.mockClear());

describe('PeriodSelector initial period', () => {
  it('starts on the month without the prop', async () => {
    const onChange = jest.fn();
    await render(<PeriodSelector idPrefix="t" onChange={onChange} />);
    const month = studioPeriod('month', new Date(), 'Europe/Paris');
    expect(onChange).toHaveBeenLastCalledWith(month);
    expect(screen.getByRole('button', { name: 'This month' })).toHaveProp('aria-pressed', true);
  });

  it('the bookings screen opens on the current week', async () => {
    await render(<BookingsAdminScreen />);
    const week = studioPeriod('week', new Date(), 'Europe/Paris');
    expect(screen.getByRole('button', { name: 'This week' })).toHaveProp('aria-pressed', true);
    expect(mockList).toHaveBeenCalled();
    const params = mockList.mock.calls[0][0] as { from: string; to: string };
    expect(params.from).toBe(startOfStudioDay(week.fromDate, 'Europe/Paris').toISOString());
    expect(params.to).toBe(
      startOfStudioDay(shiftDate(week.toDate, 1), 'Europe/Paris').toISOString(),
    );
  });
});
