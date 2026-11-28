import { render, waitFor } from '@testing-library/react-native';
import type { MyProfile } from '@iris/api-client';

// Release 0.2.0: /account/profile reported "loaded" at once, so the footer appeared and was then
// pushed down when the profile arrived (CLS 0.526). The screen reports its own loading state.
let mockResolve: (value: { profile: MyProfile; etag: string }) => void = () => undefined;
jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
jest.mock('../../src/features/profile/api', () => ({
  profileClient: () => ({
    getMyProfile: () => new Promise((resolve) => (mockResolve = resolve as typeof mockResolve)),
    updateMyProfile: jest.fn(),
  }),
}));
jest.mock('../../src/features/auth/current-user', () => ({ refreshSession: jest.fn() }));
jest.mock('../../src/features/public-catalog/page-head', () => ({ PageHead: () => null }));
jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => ({ timeZone: 'Europe/Paris' }),
}));
jest.mock('../../src/ui/toast', () => ({
  useToast: () => ({ show: jest.fn(), dismiss: jest.fn() }),
}));
const mockLoading = jest.fn();
jest.mock('../../src/features/public-catalog/page-loading', () => ({
  usePublicPageLoading: (loading: boolean) => mockLoading(loading),
}));

import { ProfileScreen } from '../../src/features/profile/profile-screen';
import { initI18n } from '../../src/i18n';

beforeAll(async () => {
  await initI18n('en');
});

it('reports loading until the profile is fetched, then loaded', async () => {
  await render(<ProfileScreen variant="student" />);
  expect(mockLoading).toHaveBeenLastCalledWith(true);
  expect(mockLoading).not.toHaveBeenCalledWith(false);
  mockResolve({
    profile: {
      email: 'lea@example.test',
      givenName: 'Lea',
      familyName: 'Martin',
      publicDisplayName: null,
      publicDisplayNameAllowed: false,
      phone: null,
      address: null,
      birthDate: null,
      pendingEmailChange: null,
      emailChangeAllowed: true,
    },
    etag: '"v1"',
  });
  await waitFor(() => expect(mockLoading).toHaveBeenLastCalledWith(false));
});
