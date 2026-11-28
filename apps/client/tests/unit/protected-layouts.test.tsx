import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import i18n from 'i18next';
import { render, screen, within } from '@testing-library/react-native';

// Feature 007 T034 (bug 4): a deep link into a signed-in area must keep its path. The admin and
// student layouts render a redirect (signed out) or a notice (owner-only) instead of the page;
// if their navigator unmounted for that, the router lost the requested route and the redirect
// returned to `/admin` or `/`. Both layouts therefore keep a `Navigator` mounted around
// whatever they render. The router itself only runs in the browser, so the export-and-Playwright
// check (tests/e2e/admin-menu.spec.ts, deep links) is the boundary test.
let mockPath = '/admin/account';
let mockParams: Record<string, string> = {};
let mockSession: unknown = { status: 'signed-out' };

jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({ width: 1280, height: 900, scale: 1, fontScale: 1 }),
}));
jest.mock('expo-router', () => {
  const { Text, View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    Navigator: ({ children }: { children: React.ReactNode }) => (
      <View testID="navigator">{children}</View>
    ),
    Redirect: ({ href }: { href: unknown }) => <Text>{`redirect:${JSON.stringify(href)}`}</Text>,
    Slot: () => <Text>page-content</Text>,
    Link: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    usePathname: () => mockPath,
    useGlobalSearchParams: () => mockParams,
  };
});
jest.mock('../../src/features/auth/current-user', () => ({
  useSession: () => mockSession,
}));
jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => ({ studio: { name: 'Studio Test' } }),
}));
jest.mock('../../src/features/public-catalog/public-shell', () => ({
  WIDE_LAYOUT: 1024,
  PublicShell: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
jest.mock('../../src/features/admin/access-ended', () => ({ AccessEnded: () => null }));

import AdminLayout from '../../app/(admin)/admin/_layout';
import StudentLayout from '../../app/(student)/_layout';
import { returnToFor } from '../../src/features/auth/return-to';
import { initI18n } from '../../src/i18n';

beforeAll(async () => {
  await initI18n('en');
});
beforeEach(() => {
  mockPath = '/admin/account';
  mockParams = {};
  mockSession = { status: 'signed-out' };
});

const redirectTo = (returnTo: string) =>
  `redirect:${JSON.stringify({ pathname: '/sign-in', params: { returnTo } })}`;

describe('returnToFor', () => {
  it('keeps the path and the query, and leaves out dynamic segments', () => {
    expect(returnToFor('/admin/offers', { tab: 'vouchers' })).toBe('/admin/offers?tab=vouchers');
    expect(returnToFor('/admin/rosters/c1', { classId: 'c1', view: 'list' })).toBe(
      '/admin/rosters/c1?view=list',
    );
    expect(returnToFor('/account/notifications', {})).toBe('/account/notifications');
  });
});

describe('protected layouts keep their navigator while they redirect', () => {
  it('admin: signed out, the redirect sits inside the navigator with path and query', async () => {
    mockPath = '/admin/offers';
    mockParams = { tab: 'vouchers' };
    await render(<AdminLayout />);
    const navigator = screen.getByTestId('navigator');
    expect(within(navigator).getByText(redirectTo('/admin/offers?tab=vouchers'))).toBeTruthy();
  });

  it('admin: the owner-only notice for a professor also sits inside the navigator', async () => {
    mockPath = '/admin/finance';
    mockSession = { status: 'signed-in', user: { roles: ['professor'] } };
    await render(<AdminLayout />);
    const navigator = screen.getByTestId('navigator');
    expect(within(navigator).getByText(i18n.t('admin.reserved.title'))).toBeTruthy();
    expect(within(navigator).queryByText('page-content')).toBeNull();
  });

  it('student: signed out, the redirect sits inside the navigator with the full path', async () => {
    mockPath = '/account/notifications';
    await render(<StudentLayout />);
    const navigator = screen.getByTestId('navigator');
    expect(within(navigator).getByText(redirectTo('/account/notifications'))).toBeTruthy();
  });
});
