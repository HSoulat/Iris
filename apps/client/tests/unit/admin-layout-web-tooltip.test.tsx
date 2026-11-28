import { beforeAll, describe, expect, it, jest } from '@jest/globals';
import { PortalHost } from '@rn-primitives/portal';
import { render, screen } from '@testing-library/react-native';
import { View } from 'react-native';

// Feature 007 T034 (bug): on web, `@rn-primitives/tooltip` forces role="button" onto the trigger's
// child (it drops a `role` given to the trigger), and react-native-web renders that as a real
// <button> around the menu link (axe nested-interactive). Jest otherwise loads the native
// implementation, so this test loads the web one. The e2e axe checks in admin-menu.spec.ts stay
// the boundary test with the real DOM.
jest.mock('@rn-primitives/tooltip', () => {
  const path = jest.requireActual<typeof import('path')>('path');
  const dir = path.dirname(require.resolve('@rn-primitives/tooltip'));
  return jest.requireActual(path.join(dir, 'tooltip.web.js'));
});
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({ width: 1280, height: 900, scale: 1, fontScale: 1 }),
}));
jest.mock('expo-router', () => {
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    Navigator: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    useGlobalSearchParams: () => ({}),
    usePathname: () => '/admin/schedule',
    Redirect: () => null,
    Link: ({ children }: { children: React.ReactElement }) => children,
    Slot: () => <Text>page-content</Text>,
  };
});
jest.mock('../../src/features/auth/current-user', () => ({
  useSession: () => ({ status: 'signed-in', user: { roles: ['owner'] } }),
}));
jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => ({ studio: { name: 'Studio Test' } }),
}));
jest.mock('../../src/features/public-catalog/public-shell', () => ({ WIDE_LAYOUT: 1024 }));
jest.mock('../../src/features/admin/guard', () => ({
  SectionGuard: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
jest.mock('../../src/features/admin/access-ended', () => ({ AccessEnded: () => null }));

import AdminLayout from '../../app/(admin)/admin/_layout';
import { initI18n } from '../../src/i18n';

beforeAll(async () => {
  // Radix listens on `document` for the pointer that closes a tooltip.
  Object.assign(globalThis, {
    document: { addEventListener: () => undefined, removeEventListener: () => undefined },
  });
  // The web trigger writes `dataset.state` and `type` on its node, which a DOM element has and a
  // test-renderer host instance does not.
  Object.defineProperty(View.prototype, 'dataset', {
    configurable: true,
    get(this: { _dataset?: Record<string, string> }) {
      return (this._dataset ??= {});
    },
  });
  await initI18n('en');
});

function ancestorRoles(node: { parent: unknown }): string[] {
  const roles: string[] = [];
  let current = node.parent as { props?: Record<string, unknown>; parent: unknown } | null;
  while (current) {
    const role = current.props?.role ?? current.props?.accessibilityRole;
    if (typeof role === 'string') roles.push(role);
    current = current.parent as typeof current;
  }
  return roles;
}

describe('menu entries with the web tooltip trigger', () => {
  it('has no button around any menu link', async () => {
    await render(
      <>
        <AdminLayout />
        <PortalHost />
      </>,
    );
    const links = screen.getAllByRole('link');
    expect(links.length).toBeGreaterThan(5);
    for (const link of links) expect(ancestorRoles(link)).not.toContain('button');
  });
});
