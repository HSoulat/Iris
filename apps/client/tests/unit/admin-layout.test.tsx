import AsyncStorage from '@react-native-async-storage/async-storage';
import { afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import i18n from 'i18next';
import { PortalHost } from '@rn-primitives/portal';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Platform, View } from 'react-native';

// Feature 007 T033 (US2, FR-002/FR-003/FR-004/FR-036): the admin shell. Wide screens get a
// sidebar or a 64 px rail; narrow ones get a header button and a sheet over a page that stays
// mounted. Real focus movement, Escape, and the focus trap run in the browser, so e2e T034
// covers them.
let mockWidth = 1280;
let mockPath = '/admin/schedule';
let mockRoles: string[] = ['owner'];
let mockSlotMounts = 0;
const mockNavigate = jest.fn();

jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({ width: mockWidth, height: 900, scale: 1, fontScale: 1 }),
}));
jest.mock('expo-router', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    Navigator: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    useGlobalSearchParams: () => ({}),
    usePathname: () => mockPath,
    Redirect: ({ href }: { href: string }) => <Text>{`redirect:${String(href)}`}</Text>,
    // Like the real Link, pass every prop to the child; compose the press handlers.
    Link: ({
      children,
      href,
      onPress,
      ...rest
    }: {
      children: React.ReactElement<{ onPress?: () => void }>;
      href: string;
      onPress?: () => void;
    }) =>
      React.cloneElement(children, {
        ...rest,
        onPress: () => {
          mockNavigate(href);
          onPress?.();
        },
      } as object),
    Slot: () => {
      React.useEffect(() => {
        mockSlotMounts += 1;
      }, []);
      return <Text>page-content</Text>;
    },
  };
});
jest.mock('../../src/features/auth/current-user', () => ({
  useSession: () => ({ status: 'signed-in', user: { roles: mockRoles } }),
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
import { visibleSections } from '../../src/features/admin/menu';
import { initI18n } from '../../src/i18n';
import { setAdminMenuCollapsed } from '../../src/preferences/admin-menu';
import type { KeyValueStorage } from '../../src/preferences/storage';

const memory: KeyValueStorage = { getItem: () => null, setItem: () => undefined };

beforeAll(async () => {
  await initI18n('en');
});

beforeEach(async () => {
  mockWidth = 1280;
  mockPath = '/admin/schedule';
  mockRoles = ['owner'];
  mockSlotMounts = 0;
  mockNavigate.mockReset();
  setAdminMenuCollapsed(false, memory);
  await AsyncStorage.clear();
});

afterEach(() => {
  jest.restoreAllMocks();
});

const label = (id: string) => i18n.t(`admin.menu.${id}`);

async function renderLayout() {
  return render(
    <>
      <AdminLayout />
      <PortalHost />
    </>,
  );
}

/** Every accessible name in tree order, to check what comes first. */
function labelsInOrder(): string[] {
  const names: string[] = [];
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    const { props, children } = node as {
      props?: Record<string, unknown>;
      children?: unknown[] | null;
    };
    const name = props?.['aria-label'] ?? props?.accessibilityLabel;
    if (typeof name === 'string') names.push(name);
    children?.forEach(walk);
  };
  const tree = screen.toJSON();
  (Array.isArray(tree) ? tree : [tree]).forEach(walk);
  return names;
}

/** Roles of every host ancestor of `node`, to find an interactive wrapper around a link. */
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

describe('menu entries are single interactive elements (axe nested-interactive)', () => {
  it('has no button around any sidebar link', async () => {
    await renderLayout();
    const links = screen.getAllByRole('link');
    expect(links.length).toBeGreaterThan(visibleSections('owner').length);
    for (const link of links) expect(ancestorRoles(link)).not.toContain('button');
  });

  it('has no button around any rail link', async () => {
    setAdminMenuCollapsed(true, memory);
    await renderLayout();
    for (const link of screen.getAllByRole('link')) {
      expect(ancestorRoles(link)).not.toContain('button');
    }
  });

  it('has no button around any sheet link', async () => {
    mockWidth = 600;
    await renderLayout();
    fireEvent.press(screen.getByLabelText('Open menu'));
    const links = await screen.findAllByRole('link');
    for (const link of links) expect(ancestorRoles(link)).not.toContain('button');
  });
});

describe('personal menu in the admin shell', () => {
  it('is in the wide shell', async () => {
    await renderLayout();
    expect(screen.getByLabelText(i18n.t('menu.label'))).toBeTruthy();
  });

  it('is in the phone header', async () => {
    mockWidth = 600;
    await renderLayout();
    expect(screen.getByTestId('header-personal-menu')).toBeTruthy();
  });
});

describe('wide layout (at least 1024 px)', () => {
  it('shows the grouped sidebar with group headings and every section for the owner', async () => {
    await renderLayout();
    for (const heading of ['Teaching', 'Public site', 'Business', 'Administration']) {
      expect(screen.getByText(heading)).toBeTruthy();
    }
    for (const section of visibleSections('owner')) {
      expect(screen.getByText(i18n.t(section.label))).toBeTruthy();
    }
    expect(screen.getByText('page-content')).toBeTruthy();
    expect(screen.queryByLabelText('Open menu')).toBeNull();
  });

  it('sizes the expanded sidebar to min(20vw, 240px) and the rail to 64 px', async () => {
    const original = Platform.OS;
    Platform.OS = 'web';
    try {
      await renderLayout();
      expect(screen.getByTestId('admin-sidebar').props.style).toMatchObject({
        width: 'min(20vw, 240px)',
      });
      await fireEvent.press(screen.getByLabelText('Collapse the menu'));
      expect(screen.getByTestId('admin-sidebar').props.style).toMatchObject({ width: 64 });
    } finally {
      Platform.OS = original;
    }
  });

  it('puts the collapse toggle before every menu entry', async () => {
    await renderLayout();
    const names = labelsInOrder();
    expect(names.indexOf('Collapse the menu')).toBeGreaterThanOrEqual(0);
    expect(names.indexOf('Collapse the menu')).toBeLessThan(names.indexOf(label('overview')));
  });

  it('marks only the current section with aria-current', async () => {
    await renderLayout();
    const current = screen.getAllByLabelText(label('schedule'));
    expect(current.some((node) => node.props['aria-current'] === 'page')).toBe(true);
    const other = screen.getByLabelText(label('rosters'));
    expect(other.props['aria-current']).toBeUndefined();
  });

  it('collapses to a rail, remembers the choice under iris.adminMenu, and expands again', async () => {
    await renderLayout();
    await fireEvent.press(screen.getByLabelText('Collapse the menu'));
    expect(screen.queryByText(label('schedule'))).toBeNull();
    expect(await AsyncStorage.getItem('iris.adminMenu')).toBe('collapsed');
    // Each entry keeps its full label as the accessible name.
    expect(screen.getByLabelText(label('schedule'))).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Expand the menu'));
    expect(screen.getByText(label('schedule'))).toBeTruthy();
    expect(await AsyncStorage.getItem('iris.adminMenu')).toBe('expanded');
  });

  it('starts collapsed when the device remembers it', async () => {
    await AsyncStorage.setItem('iris.adminMenu', 'collapsed');
    await renderLayout();
    expect(await screen.findByLabelText('Expand the menu')).toBeTruthy();
    expect(screen.queryByText(label('schedule'))).toBeNull();
  });

  it('starts expanded and keeps a collapse for the visit when storage is blocked', async () => {
    jest.spyOn(AsyncStorage, 'getItem').mockRejectedValue(new Error('blocked'));
    jest.spyOn(AsyncStorage, 'setItem').mockRejectedValue(new Error('blocked'));
    await renderLayout();
    expect(screen.getByLabelText('Collapse the menu')).toBeTruthy();
    expect(screen.getByText(label('schedule'))).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Collapse the menu'));
    expect(screen.getByLabelText('Expand the menu')).toBeTruthy();
    expect(screen.queryByText(label('schedule'))).toBeNull();
  });

  it('starts expanded and survives synchronous storage errors', async () => {
    jest.spyOn(AsyncStorage, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    jest.spyOn(AsyncStorage, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    await renderLayout();
    await fireEvent.press(screen.getByLabelText('Collapse the menu'));
    expect(screen.getByLabelText('Expand the menu')).toBeTruthy();
  });

  it('replaces headings by 1 px dividers and keeps each group named in the rail', async () => {
    await renderLayout();
    expect(screen.queryAllByTestId('admin-menu-divider')).toHaveLength(0);
    await fireEvent.press(screen.getByLabelText('Collapse the menu'));
    expect(screen.queryByText('Teaching')).toBeNull();
    expect(screen.getAllByTestId('admin-menu-divider')).toHaveLength(3);
    for (const name of ['Teaching', 'Public site', 'Business', 'Administration']) {
      expect(screen.getByLabelText(name).props.role).toBe('group');
    }
  });

  it('keeps owner-only sections out of the professor menu, with one divider between groups', async () => {
    mockRoles = ['professor'];
    await renderLayout();
    expect(screen.queryByText(label('team'))).toBeNull();
    expect(screen.queryByText(label('finance'))).toBeNull();
    expect(screen.queryByText(label('appearance'))).toBeNull();
    expect(screen.getByText(label('teacherProfile'))).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Collapse the menu'));
    expect(screen.getAllByTestId('admin-menu-divider')).toHaveLength(3);
  });

  it('shows the full label in a tooltip on long press, in the rail too', async () => {
    // The mocked View never reports a position, which the tooltip needs to show.
    const proto = (View as unknown as { prototype: { measure: jest.Mock } }).prototype;
    proto.measure.mockImplementation(((callback: (...args: number[]) => void) =>
      callback(0, 0, 44, 44, 10, 100)) as never);
    await renderLayout();
    await fireEvent.press(screen.getByLabelText('Collapse the menu'));
    expect(screen.queryByText(label('rosters'))).toBeNull();
    await fireEvent(screen.getByLabelText(label('rosters')), 'longPress');
    expect(await screen.findByText(label('rosters'))).toBeTruthy();
  });

  it('still navigates on a tap, without opening the tooltip', async () => {
    await renderLayout();
    await fireEvent.press(screen.getByLabelText('Collapse the menu'));
    await fireEvent.press(screen.getByLabelText(label('rosters')));
    expect(mockNavigate).toHaveBeenCalledWith('/admin/rosters');
    expect(screen.queryByText(label('rosters'))).toBeNull();
  });

  it('lets long labels wrap to two lines, then truncate', async () => {
    await renderLayout();
    expect(screen.getByText(label('rosters')).props.numberOfLines).toBe(2);
  });
});

describe('narrow layout (below 1024 px)', () => {
  beforeEach(() => {
    mockWidth = 390;
  });

  it('has no sidebar and a header menu button that opens a sheet', async () => {
    await renderLayout();
    expect(screen.queryByTestId('admin-sidebar')).toBeNull();
    expect(screen.queryByText(label('rosters'))).toBeNull();
    await fireEvent.press(screen.getByLabelText('Open menu'));
    expect(screen.getByText(label('rosters'))).toBeTruthy();
    expect(screen.getByText('Teaching')).toBeTruthy();
  });

  it('has no entry tooltip in the sheet, so Escape reaches the sheet first (FR-003)', async () => {
    // On the web an open tooltip is the topmost layer and takes the first Escape. The sheet moves
    // focus to the current entry, which would open it. The sheet shows the labels anyway.
    const proto = (View as unknown as { prototype: { measure: jest.Mock } }).prototype;
    proto.measure.mockImplementation(((callback: (...args: number[]) => void) =>
      callback(0, 0, 44, 44, 10, 100)) as never);
    await renderLayout();
    await fireEvent.press(screen.getByLabelText('Open menu'));
    await fireEvent(screen.getByLabelText(label('rosters')), 'longPress');
    expect(screen.getAllByText(label('rosters'))).toHaveLength(1);
  });

  it('keeps the page mounted while the sheet is open and after it closes', async () => {
    await renderLayout();
    await fireEvent.press(screen.getByLabelText('Open menu'));
    expect(screen.getByText('page-content')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Close menu'));
    expect(screen.queryByText(label('rosters'))).toBeNull();
    expect(screen.getByText('page-content')).toBeTruthy();
    expect(mockSlotMounts).toBe(1);
  });

  it('closes on the close button, outside the sheet, and when an entry is chosen', async () => {
    await renderLayout();
    await fireEvent.press(screen.getByLabelText('Open menu'));
    await fireEvent.press(screen.getByTestId('admin-menu-overlay'));
    expect(screen.queryByText(label('rosters'))).toBeNull();

    await fireEvent.press(screen.getByLabelText('Open menu'));
    await fireEvent.press(screen.getByText(label('rosters')));
    expect(mockNavigate).toHaveBeenCalledWith('/admin/rosters');
    expect(screen.queryByText(label('rosters'))).toBeNull();
  });

  it('marks the current section in the sheet', async () => {
    await renderLayout();
    await fireEvent.press(screen.getByLabelText('Open menu'));
    const current = screen.getAllByLabelText(label('schedule'));
    expect(current.some((node) => node.props['aria-current'] === 'page')).toBe(true);
  });

  it('gives the open sheet an accessible name and the menu button its state', async () => {
    await renderLayout();
    const button = screen.getByLabelText('Open menu');
    expect(button.props.accessibilityState?.expanded).toBe(false);
    expect(screen.queryByLabelText('Administration menu')).toBeNull();
    await fireEvent.press(button);
    expect(screen.getAllByLabelText('Administration menu').length).toBeGreaterThan(0);
  });
});

describe('phone header and sheet fit (015 T018)', () => {
  beforeEach(() => {
    mockWidth = 320;
  });

  it('keeps the studio name on one line next to the personal menu and the menu button', async () => {
    await renderLayout();
    expect(screen.getByText('Studio Test').props.numberOfLines).toBe(1);
    expect(screen.getByTestId('header-personal-menu')).toBeTruthy();
    expect(screen.getByLabelText('Open menu')).toBeTruthy();
  });

  it('keeps the sheet title and close button outside the scrolling list', async () => {
    await renderLayout();
    await fireEvent.press(screen.getByLabelText('Open menu'));
    const inScroll = (node: { parent: unknown }) => {
      let current = node.parent as { type?: unknown; parent: unknown } | null;
      while (current) {
        if (String(current.type).includes('ScrollView')) return true;
        current = current.parent as typeof current;
      }
      return false;
    };
    const close = screen.getByLabelText('Close menu');
    expect(inScroll(close)).toBe(false);
    expect(inScroll(screen.getByTestId('admin-menu-sheet-title'))).toBe(false);
    expect(inScroll(screen.getByText(label('rosters')))).toBe(true);
  });

  it('closes the sheet when the layout turns wide, and the page stays mounted', async () => {
    const view = await renderLayout();
    await fireEvent.press(screen.getByLabelText('Open menu'));
    expect(screen.getByText(label('rosters'))).toBeTruthy();
    // A new element each time: React skips an element it has already rendered.
    const tree = () => (
      <>
        <AdminLayout />
        <PortalHost />
      </>
    );
    mockWidth = 1280;
    await act(async () => {
      await view.rerender(tree());
    });
    mockWidth = 320;
    await act(async () => {
      await view.rerender(tree());
    });
    expect(screen.queryByText(label('rosters'))).toBeNull();
    expect(screen.getByLabelText('Open menu').props.accessibilityState?.expanded).toBe(false);
    expect(mockSlotMounts).toBe(1);
  });

  it('is a full-width bottom sheet like the personal menu sheet', async () => {
    await renderLayout();
    await fireEvent.press(screen.getByLabelText('Open menu'));
    const overlay = screen.getByTestId('admin-menu-overlay');
    const className = String(overlay.props.className ?? '');
    expect(className).toContain('justify-end');
    expect(className).toContain('items-stretch');
    const [content] = screen.getAllByLabelText('Administration menu');
    const contentClass = String(content?.props.className ?? '');
    expect(contentClass).toContain('w-full');
    expect(contentClass).toContain('rounded-t-lg');
    expect(contentClass).not.toContain('w-80');
  });

  it('keeps groups, the role filter and the current mark for a professor', async () => {
    mockRoles = ['professor'];
    await renderLayout();
    await fireEvent.press(screen.getByLabelText('Open menu'));
    expect(screen.getByText(label('rosters'))).toBeTruthy();
    const owner = visibleSections('owner').filter(
      (section) => !visibleSections('professor').some((other) => other.id === section.id),
    );
    expect(owner.length).toBeGreaterThan(0);
    for (const section of owner) expect(screen.queryByText(i18n.t(section.label))).toBeNull();
    const current = screen.getAllByLabelText(label('schedule'));
    expect(current.some((node) => node.props['aria-current'] === 'page')).toBe(true);
  });
});

describe('resizing', () => {
  it('keeps the page mounted from phone to desktop and back', async () => {
    mockWidth = 390;
    const view = await renderLayout();
    mockWidth = 1280;
    await view.rerender(
      <>
        <AdminLayout />
        <PortalHost />
      </>,
    );
    expect(screen.getByLabelText('Collapse the menu')).toBeTruthy();
    mockWidth = 390;
    await act(async () => {
      await view.rerender(
        <>
          <AdminLayout />
          <PortalHost />
        </>,
      );
    });
    expect(screen.getByLabelText('Open menu')).toBeTruthy();
    expect(mockSlotMounts).toBe(1);
  });
});

describe('stored collapse on the web', () => {
  async function startsCollapsed(stored: string | 'throws'): Promise<boolean> {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: () => {
          if (stored === 'throws') throw new Error('blocked');
          return stored;
        },
      },
    });
    try {
      let loaded: typeof import('../../src/preferences/admin-menu') | undefined;
      jest.isolateModules(() => {
        // The isolated registry has its own copy of react-native.
        require('react-native').Platform.OS = 'web';
        loaded = require('../../src/preferences/admin-menu');
      });
      // Nothing stored through the async path: this returns the value the store started with.
      return await (loaded as NonNullable<typeof loaded>).loadAdminMenu(memory);
    } finally {
      Reflect.deleteProperty(globalThis, 'localStorage');
    }
  }

  it('starts collapsed from the first render when localStorage says so', async () => {
    expect(await startsCollapsed('collapsed')).toBe(true);
  });

  it('starts expanded when localStorage says expanded or throws', async () => {
    expect(await startsCollapsed('expanded')).toBe(false);
    expect(await startsCollapsed('throws')).toBe(false);
  });
});
