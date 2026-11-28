import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { render } from '@testing-library/react-native';

// T113: the old studio-profile and settings/appearance addresses still lead somewhere.
const mockRedirect = jest.fn<(href: string) => void>();
let mockRoles: string[] = ['owner'];

jest.mock('expo-router', () => ({
  Redirect: ({ href }: { href: string }) => {
    mockRedirect(href);
    return null;
  },
}));
jest.mock('../../src/features/auth/current-user', () => ({
  useSession: () => ({ status: 'signed-in', user: { id: 'u1', roles: mockRoles } }),
}));

import AppearanceRedirect from '../../app/(admin)/admin/settings/appearance';
import StudioProfileRedirect from '../../app/(admin)/admin/studio-profile/index';

describe('legacy admin addresses', () => {
  beforeEach(() => {
    mockRedirect.mockReset();
    mockRoles = ['owner'];
  });

  it('sends /admin/settings/appearance to /admin/appearance', async () => {
    await render(<AppearanceRedirect />);
    expect(mockRedirect).toHaveBeenCalledWith('/admin/appearance');
  });

  it('sends the owner from /admin/studio-profile to Content', async () => {
    await render(<StudioProfileRedirect />);
    expect(mockRedirect).toHaveBeenCalledWith('/admin/content');
  });

  it('sends a professor from /admin/studio-profile to their own profile', async () => {
    mockRoles = ['professor'];
    await render(<StudioProfileRedirect />);
    expect(mockRedirect).toHaveBeenCalledWith('/admin/profile');
  });
});
