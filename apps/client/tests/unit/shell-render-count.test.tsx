import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { render } from '@testing-library/react-native';

// Feature 007 (T053/T061, FR-079): the public, student, and admin shells are mounted by their
// group layouts, so a route change re-renders only the `Slot`; the header does not redraw.
// A layout re-render with the same inputs (what a pathname change causes) must not reach it.

let mockPath = '/schedule';
jest.mock('expo-router', () => {
  return {
    Navigator: ({ children }: { children: unknown }) => children,
    Slot: () => null,
    Redirect: () => null,
    Link: ({ children }: { children: unknown }) => children,
    router: { push: jest.fn(), replace: jest.fn() },
    usePathname: () => mockPath,
    useGlobalSearchParams: () => ({}),
  };
});

jest.mock('../../src/features/auth/current-user', () => ({
  useSession: () => ({
    status: 'signed-in',
    user: { roles: ['owner'], agreementAcceptanceRequired: false, preferredLanguage: 'fr' },
  }),
}));

const mockHeaderRenders = jest.fn();
jest.mock('../../src/features/appearance/resolve-nav', () => {
  const actual = jest.requireActual('../../src/features/appearance/resolve-nav') as {
    resolveNav: (...args: unknown[]) => unknown;
  };
  // Only the public header calls `resolveNav`, once per render.
  return {
    ...actual,
    resolveNav: (...args: unknown[]) => {
      mockHeaderRenders();
      return actual.resolveNav(...args);
    },
  };
});

const mockAdminHeaderRenders = jest.fn();
jest.mock('../../src/features/appearance/studio-name', () => ({
  StudioNameText: ({ name }: { name: string }) => {
    mockAdminHeaderRenders();
    const { Text } = jest.requireActual('react-native') as typeof import('react-native');
    return <Text>{name}</Text>;
  },
}));

import AdminLayout from '../../app/(admin)/admin/_layout';
import PublicLayout from '../../app/(public)/_layout';
import StudentLayout from '../../app/(student)/_layout';
import { initI18n } from '../../src/i18n';

beforeAll(async () => {
  await initI18n('fr');
});

beforeEach(() => {
  mockPath = '/schedule';
  mockHeaderRenders.mockClear();
  mockAdminHeaderRenders.mockClear();
});

describe('shells stay mounted across navigation', () => {
  it.each([
    ['PublicShell', PublicLayout],
    ['the student shell', StudentLayout],
  ])('%s does not re-render its header on a route change', async (_name, Layout) => {
    const view = await render(<Layout />);
    expect(mockHeaderRenders).toHaveBeenCalled();
    mockHeaderRenders.mockClear();
    mockPath = '/teachers';
    await view.rerender(<Layout />);
    mockPath = '/news';
    await view.rerender(<Layout />);
    expect(mockHeaderRenders).not.toHaveBeenCalled();
  });

  it('the admin shell does not re-render its header on a route change', async () => {
    const view = await render(<AdminLayout />);
    expect(mockAdminHeaderRenders).toHaveBeenCalled();
    mockAdminHeaderRenders.mockClear();
    mockPath = '/admin/schedule';
    await view.rerender(<AdminLayout />);
    mockPath = '/admin/rosters';
    await view.rerender(<AdminLayout />);
    expect(mockAdminHeaderRenders).not.toHaveBeenCalled();
  });
});
