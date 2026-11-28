import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { render, screen } from '@testing-library/react-native';

let mockParams: Record<string, string> = {};

jest.mock('expo-router', () => ({
  router: { push: jest.fn() },
  useLocalSearchParams: () => mockParams,
}));
jest.mock('../../src/preferences/language', () => ({ useLanguage: () => 'en' }));
jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => ({ timeZone: 'Europe/Paris' }),
}));
jest.mock('../../src/features/commerce/use-pass-purchase', () => ({
  usePassPurchase: () => ({ buy: jest.fn(), failed: false }),
}));
jest.mock('../../src/features/account/student-page', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    StudentPage: ({ children }: { children: unknown }) => <View>{children as never}</View>,
    StudentGrid: ({ children }: { children: unknown }) => <View>{children as never}</View>,
    STUDENT_CARD: '',
  };
});
jest.mock('../../src/features/bookings/use-bookings', () => ({
  useStudentResource: () => ({
    state: { status: 'success', data: { passes: [], offers: [] } },
    reload: jest.fn(),
  }),
}));

import PassesScreen from '../../app/(student)/passes/index';
import { initI18n } from '../../src/i18n';

describe('passes page after a free order', () => {
  beforeEach(async () => {
    await initI18n('en');
  });

  it('shows the confirmation when opened with paid=1', async () => {
    mockParams = { paid: '1' };
    await render(<PassesScreen />);
    expect(screen.getByTestId('passes-free-confirmed')).toBeTruthy();
  });

  it('shows nothing extra otherwise', async () => {
    mockParams = {};
    await render(<PassesScreen />);
    expect(screen.queryByTestId('passes-free-confirmed')).toBeNull();
  });
});
