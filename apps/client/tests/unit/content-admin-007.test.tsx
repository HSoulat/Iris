import { afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { PortalHost } from '@rn-primitives/portal';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Platform } from 'react-native';
import { ApiError } from '@iris/api-client';

// Feature 007 (T082/T093/T094): content admin client behaviour. The image picker, the network
// clients, the router, and the session are fakes; lists, editor, converter and dialogs are real.
type Call = Record<string, unknown>;
const mockLaunch = jest.fn<(options: unknown) => Promise<unknown>>();
jest.mock('expo-image-picker', () => ({
  launchImageLibraryAsync: (options: unknown) => mockLaunch(options),
}));

const mockListPages = jest.fn<(query: Call) => Promise<unknown>>();
const mockListNews = jest.fn<(query: Call) => Promise<unknown>>();
const mockCreatePage = jest.fn<(input: Call) => Promise<unknown>>();
const mockUpdatePage = jest.fn<(id: string, version: number, changes: Call) => Promise<unknown>>();
const mockCreateNews = jest.fn<(input: Call) => Promise<unknown>>();
const mockUpdateNews = jest.fn<(id: string, version: number, changes: Call) => Promise<unknown>>();
const mockListUnused = jest.fn<(query: Call) => Promise<unknown>>();
const mockDeleteMedia = jest.fn<(id: string) => Promise<unknown>>();
const mockReplace = jest.fn();
let mockLanguages: string[] = ['fr', 'en'];
let mockRoles: string[] = ['owner'];
let mockParams: Record<string, string> = {};

jest.mock('../../src/features/teacher/api', () => {
  const client = {
    listPages: (query: Call) => mockListPages(query),
    listNews: (query: Call) => mockListNews(query),
    createPage: (input: Call) => mockCreatePage(input),
    updatePage: (id: string, version: number, changes: Call) =>
      mockUpdatePage(id, version, changes),
    createNews: (input: Call) => mockCreateNews(input),
    updateNews: (id: string, version: number, changes: Call) =>
      mockUpdateNews(id, version, changes),
  };
  return { teacherClient: () => client };
});
jest.mock('../../src/features/studio-profile/api', () => ({
  presentationClient: () => ({
    listUnusedMedia: (query: Call) => mockListUnused(query),
    deleteMedia: (id: string) => mockDeleteMedia(id),
    uploadMedia: jest.fn(),
  }),
}));
jest.mock('../../src/config/api-base-url', () => ({ apiBaseUrl: () => 'https://iris.test' }));
jest.mock('expo-router', () => {
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    useNavigation: () => null,
    useLocalSearchParams: () => mockParams,
    router: { replace: (href: unknown) => mockReplace(href), push: jest.fn() },
    Link: ({
      href,
      children,
      accessibilityLabel,
    }: {
      href: string;
      children: string;
      accessibilityLabel?: string;
    }) => (
      <Text accessibilityLabel={accessibilityLabel} accessibilityHint={href}>
        {children}
      </Text>
    ),
  };
});
jest.mock('../../src/features/auth/current-user', () => ({
  useSession: () => ({ status: 'signed-in', user: { roles: mockRoles } }),
}));
jest.mock('../../src/i18n/content-languages', () => ({
  useContentLanguages: () => mockLanguages,
}));
jest.mock('../../src/ui/page-header', () => ({
  useIsWide: () => true,
  PageHeader: () => null,
}));
jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => ({ timeZone: 'Europe/Paris', currency: 'EUR' }),
}));
// Row actions are flattened so the tests need not open the menu.
jest.mock('../../src/ui/dropdown-menu', () => {
  const { Pressable } = jest.requireActual<typeof import('react-native')>('react-native');
  const { Fragment } = jest.requireActual<typeof import('react')>('react');
  return {
    DropdownMenu: Fragment,
    DropdownMenuTrigger: () => null,
    DropdownMenuContent: Fragment,
    DropdownMenuSeparator: () => null,
    DropdownMenuItem: ({ onPress, children }: { onPress: () => void; children: unknown }) => (
      <Pressable accessibilityRole="button" onPress={onPress}>
        {children as never}
      </Pressable>
    ),
  };
});

import { FilePicker } from '../../src/features/studio-profile/file-picker';
import { initI18n } from '../../src/i18n';
import { setLanguage } from '../../src/preferences/language';
import type { KeyValueStorage } from '../../src/preferences/storage';

import ContentIndexScreen from '../../app/(admin)/admin/content/index';
import MediaScreen from '../../app/(admin)/admin/content/media';
import NewsEditorScreen from '../../app/(admin)/admin/content/news/[id]';
import PageEditorScreen from '../../app/(admin)/admin/content/pages/[id]';

const memory: KeyValueStorage = { getItem: () => null, setItem: () => undefined };
const originalOS = Platform.OS;

beforeAll(async () => {
  await initI18n('en');
  await setLanguage('en', memory);
});

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  const empty = { items: [], page: { nextCursor: null } };
  mockListPages.mockReset().mockResolvedValue(empty);
  mockListNews.mockReset().mockResolvedValue(empty);
  mockCreatePage.mockReset().mockResolvedValue({});
  mockUpdatePage.mockReset().mockResolvedValue({});
  mockCreateNews.mockReset().mockResolvedValue({});
  mockUpdateNews.mockReset().mockResolvedValue({});
  mockListUnused.mockReset().mockResolvedValue(empty);
  mockDeleteMedia.mockReset().mockResolvedValue(undefined);
  mockReplace.mockReset();
  mockLanguages = ['fr', 'en'];
  mockRoles = ['owner'];
  mockParams = {};
});

function page(id: string, slug: string, en: boolean, extra: Call = {}) {
  return {
    id,
    slug,
    title: { fr: `Titre ${slug}`, en: en ? `Title ${slug}` : null },
    body: { fr: '<p>Texte</p>', en: en ? '<p>Text</p>' : null },
    navigationPosition: 0,
    status: 'published',
    version: 3,
    publishedAt: null,
    ...extra,
  };
}

function post(id: string, en: boolean, extra: Call = {}) {
  return {
    id,
    title: { fr: `Actu ${id}`, en: en ? `News ${id}` : null },
    body: { fr: '<p>Texte</p>', en: en ? '<p>Text</p>' : null },
    status: 'draft',
    authorId: 'u1',
    publishedAt: null,
    version: 2,
    ...extra,
  };
}

describe('content list', () => {
  it('flags items without English', async () => {
    mockListPages.mockResolvedValue({
      items: [page('p1', 'about', false), page('p2', 'faq', true)],
      page: { nextCursor: null },
    });
    mockListNews.mockResolvedValue({ items: [post('n1', false)], page: { nextCursor: null } });
    await render(<ContentIndexScreen />);
    await waitFor(() => expect(screen.getByText('Titre about')).toBeTruthy());
    await waitFor(() => expect(screen.getByText('Actu n1')).toBeTruthy());
    expect(screen.getAllByText('No English')).toHaveLength(2);
  });

  it('hides the flag while English is off', async () => {
    mockLanguages = ['fr'];
    mockListPages.mockResolvedValue({
      items: [page('p1', 'about', false)],
      page: { nextCursor: null },
    });
    await render(<ContentIndexScreen />);
    await waitFor(() => expect(screen.getByText('Titre about')).toBeTruthy());
    expect(screen.queryByText('No English')).toBeNull();
    expect(screen.queryByText('English')).toBeNull();
  });

  it('sends Edit and New to the page and news editors', async () => {
    mockListPages.mockResolvedValue({
      items: [page('p1', 'about', true)],
      page: { nextCursor: null },
    });
    mockListNews.mockResolvedValue({ items: [post('n1', true)], page: { nextCursor: null } });
    await render(<ContentIndexScreen />);
    await waitFor(() => expect(screen.getByText('Titre about')).toBeTruthy());
    expect(screen.getByLabelText('Edit Titre about').props.accessibilityHint).toBe(
      '/admin/content/pages/p1',
    );
    await waitFor(() => expect(screen.getByLabelText('Edit Actu n1')).toBeTruthy());
    expect(screen.getByLabelText('Edit Actu n1').props.accessibilityHint).toBe(
      '/admin/content/news/n1',
    );
    expect(screen.getByText('New page').props.accessibilityHint).toBe('/admin/content/pages/new');
    expect(screen.getByText('New news post').props.accessibilityHint).toBe(
      '/admin/content/news/new',
    );
  });

  it('publishes and unpublishes the item as a whole, not one language', async () => {
    mockListPages.mockResolvedValue({
      items: [page('p1', 'about', true), page('p2', 'faq', true, { status: 'draft' })],
      page: { nextCursor: null },
    });
    await render(<ContentIndexScreen />);
    await waitFor(() => expect(screen.getByText('Titre about')).toBeTruthy());
    await fireEvent.press(screen.getByText('Unpublish'));
    await waitFor(() => expect(mockUpdatePage).toHaveBeenCalledWith('p1', 3, { status: 'draft' }));
    await fireEvent.press(screen.getByText('Publish'));
    await waitFor(() =>
      expect(mockUpdatePage).toHaveBeenCalledWith('p2', 3, { status: 'published' }),
    );
  });
});

describe('page editor', () => {
  it('creates a page in both languages and publishes it', async () => {
    mockParams = { id: 'new' };
    await render(<PageEditorScreen />);
    await fireEvent.changeText(screen.getByLabelText('Page address'), 'about');
    await fireEvent.changeText(screen.getByLabelText('Page title (French)'), 'À propos');
    await fireEvent.changeText(screen.getByLabelText('Page title (English)'), 'About');
    await fireEvent.changeText(screen.getByLabelText('Body (French)'), 'Bonjour');
    await fireEvent.changeText(screen.getByLabelText('Body (English)'), 'Hello');
    await fireEvent.press(screen.getByText('Publish'));
    await waitFor(() => expect(mockCreatePage).toHaveBeenCalled());
    expect(mockCreatePage).toHaveBeenCalledWith(
      expect.objectContaining({
        slug: 'about',
        title: 'À propos',
        titleEn: 'About',
        body: '<p>Bonjour</p>',
        bodyEn: '<p>Hello</p>',
        status: 'published',
      }),
    );
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/admin/content'));
  });

  it('requires French and a valid address before saving', async () => {
    mockParams = { id: 'new' };
    await render(<PageEditorScreen />);
    await fireEvent.changeText(screen.getByLabelText('Page address'), 'Not Valid');
    await fireEvent.press(screen.getByText('Save draft'));
    expect(mockCreatePage).not.toHaveBeenCalled();
    expect(screen.getByText(/Use lowercase letters, digits, and hyphens/)).toBeTruthy();
    expect(screen.getAllByText('This field is required.').length).toBeGreaterThan(0);
  });

  it('leaves the English fields out of the save while English is off', async () => {
    mockLanguages = ['fr'];
    mockParams = { id: 'p1' };
    mockListPages.mockResolvedValue({
      items: [page('p1', 'about', true)],
      page: { nextCursor: null },
    });
    await render(<PageEditorScreen />);
    await waitFor(() => expect(screen.getByLabelText('Page title (French)')).toBeTruthy());
    expect(screen.queryByLabelText('Page title (English)')).toBeNull();
    await fireEvent.changeText(screen.getByLabelText('Page title (French)'), 'Nouveau titre');
    await fireEvent.press(screen.getByText('Save changes'));
    await waitFor(() => expect(mockUpdatePage).toHaveBeenCalled());
    const sent = mockUpdatePage.mock.calls[0][2];
    expect(mockUpdatePage.mock.calls[0].slice(0, 2)).toEqual(['p1', 3]);
    expect(sent).toMatchObject({ title: 'Nouveau titre' });
    expect(sent).not.toHaveProperty('titleEn');
    expect(sent).not.toHaveProperty('bodyEn');
    expect(sent).not.toHaveProperty('navigationLabelEn');
  });

  it('clears an emptied English title with null and keeps the unsaved text on a conflict', async () => {
    mockParams = { id: 'p1' };
    mockListPages.mockResolvedValue({
      items: [page('p1', 'about', true)],
      page: { nextCursor: null },
    });
    await render(<PageEditorScreen />);
    await waitFor(() => expect(screen.getByLabelText('Page title (English)')).toBeTruthy());
    await fireEvent.changeText(screen.getByLabelText('Page title (English)'), '');
    await fireEvent.press(screen.getByText('Save changes'));
    await waitFor(() => expect(mockUpdatePage).toHaveBeenCalled());
    expect(mockUpdatePage.mock.calls[0][2]).toMatchObject({ titleEn: null });

    mockUpdatePage.mockRejectedValueOnce(
      new ApiError('stale', 412, {
        code: 'content_version_conflict',
        changedAt: '2026-10-20T10:00:00Z',
        changedBy: { userId: 'u2', displayName: 'Camille' },
      }),
    );
    await fireEvent.changeText(screen.getByLabelText('Page title (French)'), 'Mon texte');
    await fireEvent.press(screen.getByText('Save changes'));
    await waitFor(() => expect(screen.getByText(/Camille/)).toBeTruthy());
    expect(screen.getByLabelText('Page title (French)').props.value).toBe('Mon texte');
  });

  it("shows a former author's page read-only to a professor", async () => {
    mockRoles = ['professor'];
    mockParams = { id: 'p1' };
    mockListPages.mockResolvedValue({
      items: [page('p1', 'about', true, { authorAccessEndedAt: '2026-10-01T00:00:00Z' })],
      page: { nextCursor: null },
    });
    await render(<PageEditorScreen />);
    await waitFor(() => expect(screen.getByText('Titre about')).toBeTruthy());
    expect(screen.getByText(/read-only/i)).toBeTruthy();
    expect(screen.queryByText('Publish')).toBeNull();
    expect(screen.queryByText('Save changes')).toBeNull();
    expect(screen.queryByLabelText('Body (French)')).toBeNull();
  });

  it('lets the owner edit that same page', async () => {
    mockParams = { id: 'p1' };
    mockListPages.mockResolvedValue({
      items: [page('p1', 'about', true, { authorAccessEndedAt: '2026-10-01T00:00:00Z' })],
      page: { nextCursor: null },
    });
    await render(<PageEditorScreen />);
    await waitFor(() => expect(screen.getByText('Save changes')).toBeTruthy());
  });
});

describe('news editor', () => {
  it('creates a news post without English when none was written', async () => {
    mockParams = { id: 'new' };
    await render(<NewsEditorScreen />);
    await fireEvent.changeText(screen.getByLabelText('News title (French)'), 'Reprise');
    await fireEvent.changeText(screen.getByLabelText('Body (French)'), 'Dès lundi');
    await fireEvent.press(screen.getByText('Save draft'));
    await waitFor(() => expect(mockCreateNews).toHaveBeenCalled());
    const sent = mockCreateNews.mock.calls[0][0];
    expect(sent).toMatchObject({ title: 'Reprise', body: '<p>Dès lundi</p>', status: 'draft' });
    expect(sent).not.toHaveProperty('titleEn');
    expect(sent).not.toHaveProperty('bodyEn');
  });

  it('unpublishes a published post with both languages kept', async () => {
    mockParams = { id: 'n1' };
    mockListNews.mockResolvedValue({
      items: [post('n1', true, { status: 'published' })],
      page: { nextCursor: null },
    });
    await render(<NewsEditorScreen />);
    await waitFor(() => expect(screen.getByText('Unpublish')).toBeTruthy());
    await fireEvent.press(screen.getByText('Unpublish'));
    await waitFor(() => expect(mockUpdateNews).toHaveBeenCalled());
    expect(mockUpdateNews.mock.calls[0][2]).toMatchObject({
      status: 'draft',
      title: 'Actu n1',
      titleEn: 'News n1',
      bodyEn: '<p>Text</p>',
    });
  });
});

describe('unused images', () => {
  const image = (id: string, extra: Call = {}) => ({
    id,
    width: 800,
    height: 600,
    sizeBytes: 204_800,
    createdAt: '2026-10-20T10:00:00Z',
    alt: { fr: `Image ${id}`, en: null },
    ...extra,
  });

  it('lists each image with a thumbnail, its size, and its date', async () => {
    mockListUnused.mockResolvedValue({ items: [image('m1')], page: { nextCursor: null } });
    await render(
      <>
        <MediaScreen />
        <PortalHost />
      </>,
    );
    await waitFor(() => expect(screen.getByLabelText('Image m1')).toBeTruthy());
    expect(screen.getByText('200 KB')).toBeTruthy();
    expect(screen.getByText('Tue 20 Oct')).toBeTruthy();
    expect(mockListUnused).toHaveBeenCalledWith(expect.objectContaining({ limit: 50 }));
  });

  it('asks before deleting, then deletes and reloads', async () => {
    mockListUnused.mockResolvedValue({ items: [image('m1')], page: { nextCursor: null } });
    await render(
      <>
        <MediaScreen />
        <PortalHost />
      </>,
    );
    await waitFor(() => expect(screen.getByText('Delete')).toBeTruthy());
    await fireEvent.press(screen.getByText('Delete'));
    expect(mockDeleteMedia).not.toHaveBeenCalled();
    await fireEvent.press(await screen.findByText('Delete image'));
    await waitFor(() => expect(mockDeleteMedia).toHaveBeenCalledWith('m1'));
    await waitFor(() => expect(mockListUnused).toHaveBeenCalledTimes(2));
  });

  it('says how many items still use an image when deletion is refused', async () => {
    mockListUnused.mockResolvedValue({ items: [image('m1')], page: { nextCursor: null } });
    mockDeleteMedia.mockRejectedValue(
      new ApiError('in use', 409, { code: 'media_in_use', usageCount: 3 }),
    );
    await render(
      <>
        <MediaScreen />
        <PortalHost />
      </>,
    );
    await waitFor(() => expect(screen.getByText('Delete')).toBeTruthy());
    await fireEvent.press(screen.getByText('Delete'));
    await fireEvent.press(await screen.findByText('Delete image'));
    await waitFor(() => expect(screen.getByText('Used by 3 items')).toBeTruthy());
  });
});

describe('file-picker native branch', () => {
  beforeEach(() => {
    Object.defineProperty(Platform, 'OS', { configurable: true, get: () => 'android' });
    mockLaunch.mockReset();
  });
  afterEach(() => {
    Object.defineProperty(Platform, 'OS', { configurable: true, get: () => originalOS });
  });

  it('returns {uri, type, size} for the chosen image', async () => {
    mockLaunch.mockResolvedValue({
      canceled: false,
      assets: [
        { uri: 'file:///cache/a.png', mimeType: 'image/png', fileSize: 1234, fileName: 'a.png' },
      ],
    });
    const onPick = jest.fn();
    await render(<FilePicker label="Choose" onPick={onPick} />);
    fireEvent.press(screen.getByText('Choose'));
    await waitFor(() => expect(onPick).toHaveBeenCalledTimes(1));
    expect(onPick).toHaveBeenCalledWith(
      expect.objectContaining({ uri: 'file:///cache/a.png', type: 'image/png', size: 1234 }),
    );
  });

  it('does nothing when the picker is cancelled', async () => {
    mockLaunch.mockResolvedValue({ canceled: true, assets: null });
    const onPick = jest.fn();
    await render(<FilePicker label="Choose" onPick={onPick} />);
    fireEvent.press(screen.getByText('Choose'));
    await waitFor(() => expect(mockLaunch).toHaveBeenCalled());
    expect(onPick).not.toHaveBeenCalled();
  });
});
