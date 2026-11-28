import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { PortalHost } from '@rn-primitives/portal';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { ApiError, type Presentation, type TeacherProfile } from '@iris/api-client';

// Feature 002 (T125): the studio profile screen. Owner and professor views, upload error
// messages, and a stale draft version. API clients, session, and file picking are fakes.
const mockGetDraft = jest.fn<() => Promise<Presentation>>();
const mockSaveDraft = jest.fn<(input: unknown, version: number) => Promise<Presentation>>();
const mockPublish = jest.fn<() => Promise<Presentation>>();
const mockSaveProfile =
  jest.fn<(id: string, input: unknown, version?: number) => Promise<unknown>>();
const mockUpload = jest.fn<(input: unknown) => Promise<unknown>>();
const mockListAccounts = jest.fn<() => Promise<unknown>>();
const mockListPages = jest.fn<() => Promise<unknown>>();
const mockUpdatePage =
  jest.fn<(id: string, version: number, changes: unknown) => Promise<unknown>>();
const mockListProfiles = jest.fn<() => Promise<{ items: TeacherProfile[] }>>();
let mockRoles: string[] = ['owner'];
let mockFile: { name: string; type: string; size: number } = {
  name: 'a.png',
  type: 'image/png',
  size: 1000,
};

const mockPush = jest.fn();
jest.mock('expo-router', () => ({ router: { push: (...args: unknown[]) => mockPush(...args) } }));
jest.mock('expo-clipboard', () => ({ setStringAsync: async () => true }));
jest.mock('../../src/features/admin/form', () => ({ useUnsavedChangesGuard: () => undefined }));
jest.mock('../../src/features/studio-profile/api', () => ({
  presentationClient: () => ({
    getDraftPresentation: mockGetDraft,
    saveDraftPresentation: mockSaveDraft,
    publishPresentation: mockPublish,
    saveTeacherProfile: mockSaveProfile,
    uploadMedia: mockUpload,
  }),
}));
jest.mock('../../src/features/teacher/api', () => ({
  teacherClient: () => ({
    listTeacherAccounts: mockListAccounts,
    listPages: mockListPages,
    updatePage: mockUpdatePage,
  }),
}));
jest.mock('../../src/features/public-catalog/use-catalog-resource', () => ({
  publicCatalogClient: () => ({ listTeacherProfiles: mockListProfiles }),
}));
jest.mock('../../src/features/auth/current-user', () => ({
  useSession: () => ({
    status: 'signed-in',
    user: { id: 'u1', displayName: 'Camille', roles: mockRoles },
  }),
}));
jest.mock('../../src/features/studio-profile/file-picker', () => {
  const { Button } =
    jest.requireActual<typeof import('../../src/ui/button')>('../../src/ui/button');
  const { Text } = jest.requireActual<typeof import('../../src/ui/text')>('../../src/ui/text');
  return {
    FilePicker: ({ label, onPick }: { label: string; onPick: (file: unknown) => void }) => (
      <Button onPress={() => onPick(mockFile)}>
        <Text>{label}</Text>
      </Button>
    ),
  };
});
jest.mock('../../src/features/studio-profile/preview', () => {
  const { Text } = jest.requireActual<typeof import('../../src/ui/text')>('../../src/ui/text');
  return {
    DraftPreview: ({ presentation }: { presentation: Presentation }) => (
      <Text>{`preview:${presentation.tagline.fr}`}</Text>
    ),
  };
});

import { OwnProfileScreen } from '../../src/features/studio-profile/own-profile-screen';
import { PresentationEditor } from '../../src/features/studio-profile/presentation-editor';
import { TeacherProfiles } from '../../src/features/studio-profile/teacher-profiles';
import { initI18n } from '../../src/i18n';
import { setLanguage } from '../../src/preferences/language';
import type { KeyValueStorage } from '../../src/preferences/storage';

const memory: KeyValueStorage = { getItem: () => null, setItem: () => undefined };

const DRAFT: Presentation = {
  state: 'draft',
  tagline: { fr: 'Respirer', en: null },
  introduction: { fr: '<p>Bienvenue</p>', en: null },
  heroImage: null,
  practicalInfo: { directions: { fr: '', en: null }, openingNotes: { fr: '', en: null } },
  version: 3,
};

beforeAll(async () => {
  await initI18n('fr');
  await setLanguage('en', memory);
});

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  mockRoles = ['owner'];
  mockFile = { name: 'a.png', type: 'image/png', size: 1000 };
  mockGetDraft.mockReset().mockResolvedValue(DRAFT);
  mockSaveDraft.mockReset().mockResolvedValue({ ...DRAFT, version: 4 });
  mockPublish.mockReset().mockResolvedValue({ ...DRAFT, state: 'published', version: 4 });
  mockSaveProfile.mockReset().mockResolvedValue({});
  mockUpload
    .mockReset()
    .mockResolvedValue({ id: 'm1', altText: { fr: 'x', en: null }, width: 1, height: 1 });
  mockListAccounts.mockReset().mockResolvedValue({
    items: [
      { id: 'u1', displayName: 'Camille', status: 'active' },
      { id: 'u2', displayName: 'Jules', status: 'active' },
      { id: 'u3', displayName: 'Ancien', status: 'revoked' },
    ],
  });
  mockListPages.mockReset().mockResolvedValue({
    items: [
      {
        id: 'p1',
        slug: 'a',
        title: { fr: 'Premier', en: null },
        status: 'published',
        version: 1,
        navigationPosition: 0,
      },
      {
        id: 'p2',
        slug: 'b',
        title: { fr: 'Second', en: null },
        status: 'published',
        version: 2,
        navigationPosition: 1,
      },
    ],
  });
  mockUpdatePage.mockReset().mockResolvedValue({});
  mockListProfiles.mockReset().mockResolvedValue({ items: [] });
});

const flush = () =>
  act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

async function show() {
  await render(
    <>
      {/* T113: the owner's editors live in Content and Team; a professor has their own page. */}
      {mockRoles.includes('owner') ? (
        <>
          <PresentationEditor />
          <TeacherProfiles own={null} />
        </>
      ) : (
        <OwnProfileScreen />
      )}
      <PortalHost />
    </>,
  );
  await flush();
  await flush();
}

const h1s = () =>
  screen.getAllByRole('heading').filter((node) => String(node.props['aria-level']) === '1');

describe('Owner editors (content and team pages)', () => {
  it('shows the presentation, every active teacher', async () => {
    await show();
    expect(screen.getByDisplayValue('Respirer')).toBeTruthy();
    expect(screen.getByText('Jules')).toBeTruthy();
    expect(screen.queryByText('Ancien')).toBeNull();
    expect(screen.getByText('Publish')).toBeTruthy();
  });

  it('requires the French tagline before saving', async () => {
    await show();
    await fireEvent.changeText(screen.getByDisplayValue('Respirer'), '  ');
    await fireEvent.press(screen.getByText('Save draft'));
    await flush();
    expect(screen.getByText('The French text is required.')).toBeTruthy();
    expect(mockSaveDraft).not.toHaveBeenCalled();
  });

  it('saves the draft with its version and previews unsaved text', async () => {
    await show();
    await fireEvent.changeText(screen.getByDisplayValue('Respirer'), 'Inspirer');
    await fireEvent.press(screen.getAllByText('Preview')[1]);
    expect(screen.getByText('preview:Inspirer')).toBeTruthy();
    await fireEvent.press(screen.getByText('Save draft'));
    await flush();
    expect(mockSaveDraft).toHaveBeenCalledTimes(1);
    const [input, version] = mockSaveDraft.mock.calls[0];
    expect(version).toBe(3);
    expect(input).toMatchObject({
      tagline: { fr: 'Inspirer', en: '' },
      introduction: { fr: '<p>Bienvenue</p>' },
    });
    expect(mockPublish).not.toHaveBeenCalled();
  });

  it('saves then publishes, and explains a missing hero alt text', async () => {
    await show();
    mockPublish.mockRejectedValueOnce(
      new ApiError('alt', 422, { code: 'presentation.hero_alt_required' }),
    );
    await fireEvent.press(screen.getByText('Publish'));
    await flush();
    expect(mockSaveDraft).toHaveBeenCalled();
    expect(screen.getByText(/needs French alternative text/)).toBeTruthy();
  });

  it('keeps the unsaved values on a stale draft and offers both actions (FR-029, FR-082a)', async () => {
    await show();
    await fireEvent.changeText(screen.getByDisplayValue('Respirer'), 'Inspirer');
    mockSaveDraft.mockRejectedValueOnce(
      new ApiError('stale', 412, {
        code: 'content_version_conflict',
        changedAt: '2026-10-23T09:30:00Z',
        changedBy: { displayName: 'Camille' },
      }),
    );
    await fireEvent.press(screen.getByText('Save draft'));
    await flush();
    expect(screen.getByText('This text was changed by someone else')).toBeTruthy();
    expect(screen.getByTestId('conflict-message').props.children).toMatch(
      /^Changed by Camille on /,
    );
    expect(screen.getByText('Copy my text')).toBeTruthy();
    expect(screen.getByDisplayValue('Inspirer')).toBeTruthy();
    expect(mockGetDraft).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByText('Load latest version'));
    await fireEvent.press(screen.getByText('Replace with the latest version'));
    await flush();
    expect(mockGetDraft).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('This text was changed by someone else')).toBeNull();
    expect(screen.getByDisplayValue('Respirer')).toBeTruthy();
  });

  it('shows the conflict without a name when the server sends none', async () => {
    await show();
    mockSaveDraft.mockRejectedValueOnce(
      new ApiError('stale', 412, { code: 'content_version_conflict' }),
    );
    await fireEvent.press(screen.getByText('Save draft'));
    await flush();
    expect(screen.getByText('This text was changed by someone else')).toBeTruthy();
    expect(screen.getByTestId('conflict-message').props.children).toBe(
      'Changed by another staff member.',
    );
  });

  it('edits the introduction in the rich text editor and saves it as allowlisted HTML', async () => {
    await show();
    const body = screen.getAllByLabelText('Body (French)')[0];
    expect(body.props.value).toBe('Bienvenue');
    await fireEvent.changeText(body, '## Titre\n\n- un\n- deux');
    await fireEvent.press(screen.getByText('Save draft'));
    await flush();
    expect(mockSaveDraft.mock.calls[0][0]).toMatchObject({
      introduction: { fr: '<h2>Titre</h2><ul><li>un</li><li>deux</li></ul>' },
    });
  });

  it('requires the French introduction', async () => {
    mockGetDraft.mockResolvedValue({ ...DRAFT, introduction: { fr: '', en: null } });
    await show();
    await fireEvent.press(screen.getByText('Save draft'));
    await flush();
    expect(screen.getByText('The French text is required.')).toBeTruthy();
    expect(mockSaveDraft).not.toHaveBeenCalled();
  });

  it('edits the main title next to the tagline, with the studio name as placeholder', async () => {
    mockGetDraft.mockResolvedValue({ ...DRAFT, homeTitle: 'Titre', homeTitleEn: null });
    await show();
    expect(screen.getByText('Main title')).toBeTruthy();
    expect(screen.getByDisplayValue('Titre')).toBeTruthy();
    await fireEvent.changeText(screen.getByDisplayValue('Titre'), 'Nouveau');
    await fireEvent.press(screen.getByText('Save draft'));
    await flush();
    expect(mockSaveDraft.mock.calls[0][0]).toMatchObject({
      homeTitle: 'Nouveau',
      homeTitleEn: null,
    });
  });

  it('hints at the studio name while the French main title is empty (FR-024)', async () => {
    mockGetDraft.mockResolvedValue({ ...DRAFT, homeTitle: null, homeTitleEn: 'Home' });
    await show();
    expect(screen.getByText(/Without a title, the home page shows the studio name/)).toBeTruthy();
  });

  it('hides the main title hint once the French title is set', async () => {
    mockGetDraft.mockResolvedValue({ ...DRAFT, homeTitle: 'Titre', homeTitleEn: null });
    await show();
    expect(screen.queryByText(/Without a title, the home page/)).toBeNull();
  });

  it('clears the main title with null when both fields are emptied', async () => {
    await show();
    await fireEvent.press(screen.getByText('Save draft'));
    await flush();
    expect(mockSaveDraft.mock.calls[0][0]).toMatchObject({ homeTitle: null, homeTitleEn: null });
  });

  it('shows a message next to the main title when the server refuses its length', async () => {
    await show();
    mockSaveDraft.mockRejectedValueOnce(
      new ApiError('long', 422, { code: 'presentation.home_title_invalid', field: 'homeTitle' }),
    );
    await fireEvent.press(screen.getByText('Save draft'));
    await flush();
    expect(screen.getByText('The main title can have at most 80 characters.')).toBeTruthy();
  });
});

describe('image upload messages', () => {
  const choose = async () => {
    await fireEvent.press(screen.getAllByText('Choose an image')[0]);
  };

  it('refuses a wrong type before uploading and names the formats and size', async () => {
    await show();
    mockFile = { name: 'a.gif', type: 'image/gif', size: 10 };
    await choose();
    expect(screen.getByText(/JPEG, PNG, and WebP, up to 5 MB/)).toBeTruthy();
    expect(mockUpload).not.toHaveBeenCalled();
  });

  it('refuses a file over 5 MB before uploading', async () => {
    await show();
    mockFile = { name: 'big.png', type: 'image/png', size: 6 * 1024 * 1024 };
    await choose();
    expect(screen.getByText(/This image is too large.*5 MB/)).toBeTruthy();
    expect(mockUpload).not.toHaveBeenCalled();
  });

  it('requires French alternative text, uploads, and attaches the hero image', async () => {
    await show();
    await choose();
    await fireEvent.press(screen.getByText('Upload image'));
    expect(screen.getByText('Enter the French alternative text for the image.')).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText(/Alternative text \(French\)/), ' Salle ');
    await fireEvent.press(screen.getByText('Upload image'));
    await flush();
    expect(mockUpload).toHaveBeenCalledWith(expect.objectContaining({ altText: 'Salle' }));
    expect(mockSaveDraft).toHaveBeenCalledWith({ heroMediaId: 'm1' }, 3);
  });

  it('shows the server refusal as a translated message', async () => {
    await show();
    await choose();
    await fireEvent.changeText(screen.getByLabelText(/Alternative text \(French\)/), 'Salle');
    mockUpload.mockRejectedValueOnce(new ApiError('too big', 413, { code: 'media.too_large' }));
    await fireEvent.press(screen.getByText('Upload image'));
    await flush();
    expect(screen.getByText(/Accepted formats are JPEG, PNG, and WebP, up to 5 MB/)).toBeTruthy();
    expect(screen.queryByText('too big')).toBeNull();
  });
});

describe('Professor own-profile page', () => {
  it('shows only the professor’s own profile and loads nothing else', async () => {
    mockRoles = ['professor'];
    await show();
    expect(screen.getByText('Public teacher profile')).toBeTruthy();
    expect(screen.getByText('Camille')).toBeTruthy();
    expect(screen.queryByText('Jules')).toBeNull();
    expect(screen.queryByText('Publish')).toBeNull();
    expect(screen.queryByText('Information pages')).toBeNull();
    expect(mockGetDraft).not.toHaveBeenCalled();
    expect(mockListAccounts).not.toHaveBeenCalled();
    expect(mockListPages).not.toHaveBeenCalled();
  });

  it('points to My profile for the public name (T024)', async () => {
    mockRoles = ['professor'];
    await show();
    expect(screen.getByText('Your public name is set in My profile.')).toBeTruthy();
    await fireEvent.press(screen.getByText('Open My profile'));
    expect(mockPush).toHaveBeenCalledWith('/admin/account/profile');
  });

  it('saves their own profile with a required French bio', async () => {
    mockRoles = ['professor'];
    await show();
    await fireEvent.press(screen.getByText('Save profile'));
    await flush();
    expect(screen.getByText('The French text is required.')).toBeTruthy();
    expect(mockSaveProfile).not.toHaveBeenCalled();

    await fireEvent.changeText(screen.getAllByLabelText('Body (French)')[0], 'Prof de yoga');
    await fireEvent.press(screen.getByText('Save profile'));
    await flush();
    expect(mockSaveProfile).toHaveBeenCalledWith('u1', {
      bio: '<p>Prof de yoga</p>',
      bioEn: null,
      published: false,
    });
  });

  it('sends the profile version as If-Match and shows the conflict panel on a 412', async () => {
    mockRoles = ['professor'];
    mockListProfiles.mockResolvedValue({
      items: [
        {
          teacherId: 'u1',
          displayName: 'Camille',
          bio: { fr: '<p>Ancien</p>', en: null },
          photo: null,
          published: true,
          version: 4,
        },
      ],
    });
    await show();
    mockSaveProfile.mockRejectedValueOnce(
      new ApiError('stale', 412, {
        code: 'content_version_conflict',
        changedAt: '2026-10-23T09:30:00Z',
        changedBy: { displayName: 'Jules' },
      }),
    );
    await fireEvent.changeText(screen.getAllByLabelText('Body (French)')[0], 'Nouveau');
    await fireEvent.press(screen.getByText('Save profile'));
    await flush();
    expect(mockSaveProfile).toHaveBeenCalledWith('u1', expect.anything(), 4);
    expect(screen.getByTestId('conflict-message').props.children).toMatch(/^Changed by Jules on /);
    expect(screen.getAllByLabelText('Body (French)')[0].props.value).toBe('Nouveau');

    await fireEvent.press(screen.getByText('Load latest version'));
    await fireEvent.press(screen.getByText('Replace with the latest version'));
    await flush();
    expect(screen.queryByTestId('conflict-panel')).toBeNull();
    expect(screen.getAllByLabelText('Body (French)')[0].props.value).toBe('Ancien');
  });

  it('remembers the version the server answers with', async () => {
    mockRoles = ['professor'];
    mockSaveProfile.mockResolvedValue({ version: 7 });
    await show();
    await fireEvent.changeText(screen.getAllByLabelText('Body (French)')[0], 'Un');
    await fireEvent.press(screen.getByText('Save profile'));
    await flush();
    await fireEvent.press(screen.getByText('Save profile'));
    await flush();
    expect(mockSaveProfile.mock.calls[0]).toHaveLength(2);
    expect(mockSaveProfile.mock.calls[1][2]).toBe(7);
  });
});

describe('Studio profile heading', () => {
  it('has exactly one h1, rendered by the page header', async () => {
    mockRoles = ['professor'];
    await show();
    expect(h1s()).toHaveLength(1);
    expect(screen.getByTestId('page-header-row')).toBeTruthy();
    expect(
      within(screen.getByTestId('page-header-row')).getByRole('heading', {
        name: 'Public teacher profile',
      }),
    ).toBeTruthy();
  });
});
