import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { PortalHost } from '@rn-primitives/portal';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';

// Feature 007 (T105, US7, FR-052 to FR-058): English switched off for the whole studio. The
// loader forces French and keeps the stored choice, the English affordances disappear, the
// editors show French only, and the owner turns English off from the Settings screen after a
// confirmation. Only the network clients are replaced; the published-appearance store is real.
const mockUpdateStudio = jest.fn<(changes: unknown) => Promise<unknown>>();
const mockStudio = {
  id: 's1',
  name: 'Iris',
  description: '',
  timezone: 'Europe/Paris',
  currency: 'EUR',
  location: {},
  secondaryLanguageEnabled: true,
};
const mockTeacher = {
  updateStudio: mockUpdateStudio,
  createClass: jest.fn(),
  checkConflicts: jest.fn(async () => ({ items: [{ conflicts: [] }] })),
  listLocations: async () => ({ items: [] }),
  listTeacherAccounts: async () => ({ items: [] }),
};
jest.mock('expo-router', () => ({
  useNavigation: () => null,
  router: { push: jest.fn() },
  Link: () => null,
}));
jest.mock('uniwind', () => ({
  ...(jest.requireActual('uniwind') as object),
  Uniwind: { setTheme: jest.fn(), updateCSSVariables: jest.fn() },
}));
jest.mock('../../src/features/teacher/api', () => ({
  teacherClient: () => mockTeacher,
  useTeacherResource: () => ({ state: { status: 'success', data: mockStudio } }),
}));
jest.mock('../../src/features/public-catalog/use-catalog-resource', () => ({
  publicCatalogClient: () => ({ listClassLevels: async () => ({ items: [] }) }),
}));
const mockGetCurrentAgreement = jest.fn<() => Promise<unknown>>();
jest.mock('../../src/features/privacy/api', () => ({
  privacyClient: () => ({ getCurrentAgreement: mockGetCurrentAgreement }),
  adminPrivacyClient: jest.fn(),
}));
jest.mock('../../src/features/auth/current-user', () => ({
  clearSession: jest.fn(),
  refreshSession: jest.fn(),
}));
jest.mock('../../src/features/auth/session', () => ({ signOut: jest.fn() }));
jest.mock('../../src/features/planning/locations-section', () => ({
  LocationsSection: () => null,
}));
jest.mock('../../src/features/finance/vat-section', () => ({ VatSection: () => null }));
jest.mock('../../src/features/studio-profile/file-picker', () => {
  const { Button } =
    jest.requireActual<typeof import('../../src/ui/button')>('../../src/ui/button');
  const { Text } = jest.requireActual<typeof import('../../src/ui/text')>('../../src/ui/text');
  return {
    FilePicker: ({ label, onPick }: { label: string; onPick: (file: unknown) => void }) => (
      <Button onPress={() => onPick({ name: 'a.png', type: 'image/png', size: 10 })}>
        <Text>{label}</Text>
      </Button>
    ),
  };
});

import StudioSettingsScreen from '../../app/(admin)/admin/settings/index';
import { BilingualTextField, NoEnglishBadge } from '../../src/features/admin/bilingual';
import {
  loadPublishedAppearance,
  resetPublishedAppearanceForTests,
} from '../../src/features/appearance/published-appearance';
import { MenuTab } from '../../src/features/appearance/menu-tab';
import { AgreementEditor } from '../../src/features/privacy/agreement-editor';
import { AgreementScreen } from '../../src/features/privacy/agreement-screen';
import { LegalDocument } from '../../src/features/privacy/legal-document';
import { ClassForm } from '../../src/features/planning/class-form';
import { BilingualField } from '../../src/features/studio-profile/bilingual-field';
import { ImageUpload } from '../../src/features/studio-profile/image-upload';
import { i18n, initI18n } from '../../src/i18n';
import { LocalizedText } from '../../src/i18n/localized-text';
import { LanguageSwitch } from '../../src/preferences/controls';
import {
  getDeviceLanguageChoice,
  getLanguage,
  loadLanguage,
  setLanguage,
} from '../../src/preferences/language';
import type { KeyValueStorage } from '../../src/preferences/storage';

const memory = (initial: Record<string, string> = {}): KeyValueStorage => {
  const data = { ...initial };
  return { getItem: (key) => data[key] ?? null, setItem: (key, value) => void (data[key] = value) };
};
const TOKENS = Object.fromEntries(
  [
    'surface',
    'card',
    'ink',
    'muted',
    'primary',
    'on-primary',
    'accent',
    'success',
    'warning',
    'danger',
    'divider',
    'input-border',
    'ring',
  ].map((name) => [name, '#123456']),
);

async function publish(secondaryLanguageEnabled: boolean) {
  const body = {
    isDefault: false,
    version: 1,
    tokens: { light: TOKENS, dark: TOKENS },
    menu: [],
    homeSections: [],
    logo: null,
    hasIcon: false,
    secondaryLanguageEnabled,
  };
  const fetcher = (async () =>
    new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch;
  await act(async () => {
    await loadPublishedAppearance({ storage: memory(), fetcher });
  });
}

beforeEach(async () => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://iris.test';
  resetPublishedAppearanceForTests();
  mockUpdateStudio.mockReset();
  mockUpdateStudio.mockImplementation(async (changes) => ({
    ...mockStudio,
    ...(changes as object),
  }));
  await initI18n('fr');
  await loadLanguage(memory());
});
afterEach(() => jest.restoreAllMocks());

describe('language loader', () => {
  it('forces French while English is off, keeps the stored choice, and restores it', async () => {
    await loadLanguage(memory({ 'iris.language': 'en' }));
    expect(getLanguage()).toBe('en');
    await publish(false);
    expect(getLanguage()).toBe('fr');
    expect(i18n.language).toBe('fr');
    expect(getDeviceLanguageChoice()).toBe('en');
    await publish(true);
    expect(getLanguage()).toBe('en');
    expect(i18n.language).toBe('en');
  });

  it('keeps a choice made while English is off without applying it', async () => {
    await publish(false);
    await act(async () => setLanguage('en', memory()));
    expect(getLanguage()).toBe('fr');
    expect(getDeviceLanguageChoice()).toBe('en');
    await publish(true);
    expect(getLanguage()).toBe('en');
  });
});

describe('hidden while English is off', () => {
  beforeEach(async () => {
    await publish(false);
  });

  it('renders no language switch, no-English badge, or French-only tag', async () => {
    await render(
      <>
        <LanguageSwitch />
        <NoEnglishBadge missing />
        <LocalizedText value={{ fr: 'Bonjour', en: null }} />
      </>,
    );
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByText('Pas d’anglais')).toBeNull();
    expect(screen.queryByText('Disponible en français uniquement')).toBeNull();
    expect(screen.getByText('Bonjour')).toBeTruthy();
  });
});

describe('editors show French only while English is off', () => {
  beforeEach(async () => {
    await publish(false);
  });

  it('the class form has no English title or description', async () => {
    await render(
      <ClassForm
        user={{ id: 'o1', displayName: 'Camille', role: 'owner' }}
        timeZone="Europe/Paris"
        currency="EUR"
        now={new Date('2026-10-01T10:00:00Z')}
      />,
    );
    await act(async () => undefined);
    expect(screen.getByLabelText(/^Titre \*?$/)).toBeTruthy();
    expect(screen.queryByLabelText(/anglais|english/i)).toBeNull();
  });

  it('the image alt text asks for French only', async () => {
    await render(
      <ImageUpload id="img" title="Image" image={null} onUploaded={async () => undefined} />,
    );
    await fireEvent.press(screen.getByText(/Choisir|Sélectionner|Choose/i));
    expect(screen.getByLabelText(/Texte alternatif \(français\)/i)).toBeTruthy();
    expect(screen.queryByLabelText(/anglais/i)).toBeNull();
  });

  it('the bilingual fields show French only', async () => {
    await render(
      <>
        <BilingualTextField
          id="t"
          label="Titre"
          fr="Bonjour"
          en="Hello"
          onChangeFr={() => undefined}
          onChangeEn={() => undefined}
        />
        <BilingualField id="p" label="Nom" fr="Salut" en="Hi" onChange={() => undefined} />
      </>,
    );
    expect(screen.queryByDisplayValue('Hello')).toBeNull();
    expect(screen.queryByDisplayValue('Hi')).toBeNull();
  });
});

describe('Settings, Languages section', () => {
  beforeEach(async () => {
    await initI18n('en');
    await setLanguage('en', memory());
  });

  async function renderSettings() {
    await render(
      <>
        <StudioSettingsScreen />
        <PortalHost />
      </>,
    );
  }

  it('shows French as the fixed main language and English as a switch', async () => {
    await renderSettings();
    expect(screen.getByText('French (main language)')).toBeTruthy();
    const english = screen.getByRole('switch', { name: 'English' });
    expect(english.props.accessibilityState?.checked ?? english.props['aria-checked']).toBe(true);
  });

  it('asks for confirmation listing five effects before English goes off', async () => {
    await renderSettings();
    await fireEvent.press(screen.getByRole('switch', { name: 'English' }));
    const list = await screen.findByTestId('confirm-consequences');
    expect(within(list).getAllByRole('listitem')).toHaveLength(5);
    expect(screen.getByText('Turn English off')).toBeTruthy();
    expect(screen.getByText('Cancel')).toBeTruthy();
    expect(mockUpdateStudio).not.toHaveBeenCalled();
  });

  it('cancel keeps English on and sends nothing on save', async () => {
    await renderSettings();
    await fireEvent.press(screen.getByRole('switch', { name: 'English' }));
    await fireEvent.press(await screen.findByText('Cancel'));
    await fireEvent.press(screen.getByText('Save changes'));
    expect(mockUpdateStudio).not.toHaveBeenCalled();
  });

  it('turns English off only on Save after the confirmation', async () => {
    await renderSettings();
    await fireEvent.press(screen.getByRole('switch', { name: 'English' }));
    await fireEvent.press(await screen.findByText('Turn English off'));
    expect(mockUpdateStudio).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText('Save changes'));
    await waitFor(() =>
      expect(mockUpdateStudio).toHaveBeenCalledWith({ secondaryLanguageEnabled: false }),
    );
  });
});

describe('agreement while English is off', () => {
  const agreement = {
    version: 3,
    terms: { fr: 'Conditions FR', en: 'Terms EN' },
    privacy: { fr: 'Confidentialité FR', en: 'Privacy EN' },
  };

  beforeEach(async () => {
    await loadLanguage(memory({ 'iris.language': 'en' }));
    await publish(false);
  });

  it('the student agreement screen is in French', async () => {
    mockGetCurrentAgreement.mockResolvedValue(agreement);
    await render(<AgreementScreen />);
    await waitFor(() => expect(screen.getByText('Version 3')).toBeTruthy());
    expect(screen.getByText('Conditions d’utilisation')).toBeTruthy();
    expect(screen.queryByText('Terms of use')).toBeNull();
  });

  it('the agreement text it links to is the French one, without the French-only tag', async () => {
    const fetchMock = jest.fn(async () => new Response(JSON.stringify(agreement), { status: 200 }));
    jest.spyOn(globalThis, 'fetch').mockImplementation(fetchMock as unknown as typeof fetch);
    await render(<LegalDocument part="terms" />);
    await waitFor(() => expect(screen.getByText('Conditions FR')).toBeTruthy());
    expect(screen.queryByText('Terms EN')).toBeNull();
  });

  it('the admin agreement editor shows French fields only', async () => {
    const client = () =>
      ({
        getAgreementDraft: async () => ({
          etag: '"e1"',
          draft: { ...agreement, state: 'draft', publishedAt: null },
        }),
        saveAgreementDraft: jest.fn(),
      }) as never;
    await render(<AgreementEditor client={client} />);
    await waitFor(() => expect(screen.getByDisplayValue('Conditions FR')).toBeTruthy());
    expect(screen.queryByDisplayValue('Terms EN')).toBeNull();
    expect(screen.queryByLabelText(/anglais|english/i)).toBeNull();
  });
});

describe('appearance editor while English is off', () => {
  it('the menu tab labels pages in French', async () => {
    await loadLanguage(memory({ 'iris.language': 'en' }));
    await publish(false);
    const menu = [
      {
        id: 'page-1',
        kind: 'page',
        visible: true,
        locked: false,
        page: { label: { fr: 'Tarifs', en: 'Prices' } },
      },
    ];
    await render(<MenuTab menu={menu as never} onChange={() => undefined} />);
    expect(screen.getByText(/Tarifs/)).toBeTruthy();
    expect(screen.queryByText(/Prices/)).toBeNull();
  });
});
