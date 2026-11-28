import { render, screen } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { Platform, StyleSheet, Text } from 'react-native';

import { initI18n } from '../../src/i18n';

// Feature 010 (T102): the main region no longer reserves the viewport height; it grows inside a
// scroll content that is at least the viewport tall, so short pages keep the footer at the bottom.
jest.mock('expo-linking', () => ({ openURL: jest.fn() }));
jest.mock('expo-router', () => ({
  router: { push: jest.fn() },
  usePathname: () => '/',
  Link: ({ children, href }: { children: ReactElement<object>; href: unknown }) =>
    jest.requireActual<typeof import('react')>('react').cloneElement(children, { href }),
}));
jest.mock('../../src/features/auth/current-user', () => ({
  useSession: () => ({ status: 'signed-out' }),
}));
jest.mock('../../src/config/api-base-url', () => ({ apiBaseUrl: () => undefined }));
jest.mock('../../src/preferences/controls', () => ({ PreferenceControls: () => null }));
let mockSettled = { loaded: true, appearanceSettled: true };
jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => ({
    ...mockSettled,
    studio: null,
    presentation: null,
    pages: [],
    timeZone: 'Europe/Paris',
    currency: 'EUR',
    appearance: { logo: null, menu: [] },
  }),
}));

import { PublicShell } from '../../src/features/public-catalog/public-shell';
import { usePublicPageLoading } from '../../src/features/public-catalog/page-loading';

function Loading({ loading }: { loading: boolean }) {
  usePublicPageLoading(loading);
  return <Text>screen</Text>;
}

beforeAll(async () => {
  await initI18n('fr');
});

describe('PublicShell layout', () => {
  it('fills the viewport remainder without forcing a full-height main region', async () => {
    await render(
      <PublicShell>
        <Text>content</Text>
      </PublicShell>,
    );
    const classes = String(screen.getByTestId('public-main').props.className).split(/\s+/);
    expect(classes).not.toContain('min-h-screen');
    expect(classes).toContain('flex-1');
    let content = screen.getByTestId('public-main').parent;
    while (content && typeof content.props.contentContainerClassName !== 'string') {
      content = content.parent;
    }
    expect(String(content?.props.contentContainerClassName).split(/\s+/)).toEqual(
      expect.arrayContaining(['min-h-full', 'grow']),
    );
  });

  it('leaves width and padding to the bands inside it (R13)', async () => {
    await render(
      <PublicShell>
        <Text>content</Text>
      </PublicShell>,
    );
    const main = screen.getByTestId('public-main');
    const classes = String(main.props.className).split(/\s+/);
    expect(main.props.role).toBe('main');
    expect(classes).toEqual(expect.arrayContaining(['w-full', 'flex-1']));
    for (const forbidden of ['max-w-6xl', 'px-4', 'py-6', 'gap-8', 'mx-auto']) {
      expect(classes).not.toContain(forbidden);
    }
  });

  it('renders children directly in the main region adding no container', async () => {
    await render(
      <PublicShell>
        <Text>bare</Text>
      </PublicShell>,
    );
    expect(screen.queryByTestId('public-content')).toBeNull();
  });

  it('does not reserve a window height on the main region (T142)', async () => {
    await render(
      <PublicShell>
        <Text>content</Text>
      </PublicShell>,
    );
    expect(StyleSheet.flatten(screen.getByTestId('public-main').props.style)?.minHeight).toBe(
      undefined,
    );
  });

  it('keeps the footer out while no screen has reported (T170)', async () => {
    // Async routes: the shell renders before the screen's chunk arrives.
    await render(
      <PublicShell>
        <Text>content</Text>
      </PublicShell>,
    );
    expect(screen.queryByTestId('footer-section-explore')).toBeNull();
  });

  it('shows the footer once a screen reported it is not loading (T170)', async () => {
    const view = await render(<PublicShell>{null}</PublicShell>);
    expect(screen.queryByTestId('footer-section-explore')).toBeNull();
    await view.rerender(
      <PublicShell>
        <Loading loading={false} />
      </PublicShell>,
    );
    expect(screen.getByTestId('footer-section-explore')).toBeTruthy();
  });

  it('keeps the footer while one screen replaces another in the same commit (T170)', async () => {
    const view = await render(
      <PublicShell>
        <Loading key="a" loading={false} />
      </PublicShell>,
    );
    await view.rerender(
      <PublicShell>
        <Loading key="b" loading={false} />
      </PublicShell>,
    );
    expect(screen.getByTestId('footer-section-explore')).toBeTruthy();
  });

  it('removes the footer when the screen unmounts and none replaces it (T170)', async () => {
    const view = await render(
      <PublicShell>
        <Loading loading={false} />
      </PublicShell>,
    );
    await view.rerender(<PublicShell>{null}</PublicShell>);
    expect(screen.queryByTestId('footer-section-explore')).toBeNull();
  });

  it('keeps the footer out while a screen reports loading, then mounts it (T142)', async () => {
    const view = await render(
      <PublicShell>
        <Loading loading />
      </PublicShell>,
    );
    expect(screen.queryByTestId('footer-section-explore')).toBeNull();
    await view.rerender(
      <PublicShell>
        <Loading loading={false} />
      </PublicShell>,
    );
    expect(screen.getByTestId('footer-section-explore')).toBeTruthy();
  });

  it.each([
    ['the studio data', { loaded: false, appearanceSettled: true }],
    ['the published appearance', { loaded: true, appearanceSettled: false }],
  ])('keeps the footer out until %s arrived, then mounts it (T156, T157)', async (_, pending) => {
    // The footer's address, links and columns come from that data: mounted earlier, it grows
    // when the data arrives and shifts (CLS, SC-006).
    mockSettled = pending;
    const view = await render(
      <PublicShell>
        <Loading loading={false} />
      </PublicShell>,
    );
    expect(screen.queryByTestId('footer-section-explore')).toBeNull();
    mockSettled = { loaded: true, appearanceSettled: true };
    await view.rerender(
      <PublicShell>
        <Loading loading={false} />
      </PublicShell>,
    );
    expect(screen.getByTestId('footer-section-explore')).toBeTruthy();
  });
});

afterEach(() => {
  mockSettled = { loaded: true, appearanceSettled: true };
});

describe('PublicShell skip link (T164)', () => {
  it('is the first focusable element, labelled, and the main region has its target id', async () => {
    await render(
      <PublicShell>
        <Text>content</Text>
      </PublicShell>,
    );
    const skip = screen.getByTestId('skip-to-content');
    expect(skip.props.accessibilityLabel).toBe('Aller au contenu');
    type Node = { props?: { testID?: string }; children?: unknown };
    const firstId = (n: unknown): string | undefined => {
      if (!n || typeof n !== 'object') return undefined;
      const node = n as Node;
      if (node.props?.testID) return node.props.testID;
      for (const c of Array.isArray(node.children) ? node.children : []) {
        const found = firstId(c);
        if (found) return found;
      }
      return undefined;
    };
    expect(firstId(screen.toJSON())).toBe('skip-to-content');
    expect(screen.getByTestId('public-main').props.nativeID).toBe('main-content');
  });

  it('is not a pointer target while hidden, so it never overlaps the banner under it', async () => {
    // Hidden by a translation, it lands over the environment banner above the page and axe's
    // target-size rule counts it as overlapping the banner's links.
    const select = jest
      .spyOn(Platform, 'select')
      .mockImplementation(((spec: Record<string, unknown>) => spec.web) as never);
    try {
      await render(
        <PublicShell>
          <Text>content</Text>
        </PublicShell>,
      );
    } finally {
      select.mockRestore();
    }
    const className = String(screen.getByTestId('skip-to-content').props.className ?? '');
    expect(className).toMatch(/(^|\s)pointer-events-none(\s|$)/);
    expect(className).toMatch(/(^|\s)opacity-0(\s|$)/);
    expect(className).toContain('focus-visible:pointer-events-auto');
    expect(className).toContain('focus-visible:opacity-100');
  });
});
