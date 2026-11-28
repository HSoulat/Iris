import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { render, renderHook, screen } from '@testing-library/react-native';
import { act } from 'react';

import {
  BilingualTextField,
  NoEnglishBadge,
  resolveOwnerText,
  useContentLanguages,
} from '../../src/features/admin/bilingual';
import {
  loadPublishedAppearance,
  resetPublishedAppearanceForTests,
} from '../../src/features/appearance/published-appearance';
import { BilingualField } from '../../src/features/studio-profile/bilingual-field';
import { i18n, initI18n } from '../../src/i18n';
import { LocalizedText } from '../../src/i18n/localized-text';
import { LanguageSwitch } from '../../src/preferences/controls';
import type { KeyValueStorage } from '../../src/preferences/storage';

// Feature 007 (T009, FR-055, FR-089a): the content-language layer. While English is off the
// owner sees French only; while it is on, one fallback rule applies to every owner text.
jest.mock('expo-router', () => ({ useNavigation: () => null, router: {}, Link: () => null }));
jest.mock('uniwind', () => ({
  ...(jest.requireActual('uniwind') as object),
  Uniwind: { setTheme: jest.fn(), updateCSSVariables: jest.fn() },
}));

const noStorage: KeyValueStorage = { getItem: () => null, setItem: () => undefined };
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

async function publish(extra: Record<string, unknown>) {
  const body = {
    isDefault: false,
    version: 1,
    tokens: { light: TOKENS, dark: TOKENS },
    menu: [],
    homeSections: [],
    logo: null,
    hasIcon: false,
    ...extra,
  };
  const fetcher = (async () =>
    new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch;
  await act(async () => {
    await loadPublishedAppearance({ storage: noStorage, fetcher });
  });
}

beforeEach(async () => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://iris.test';
  resetPublishedAppearanceForTests();
  await initI18n('fr');
});
afterEach(() => jest.restoreAllMocks());

describe('useContentLanguages', () => {
  it('defaults to both languages while the field is absent', async () => {
    const { result } = await renderHook(() => useContentLanguages());
    expect(result.current).toEqual(['fr', 'en']);
    await publish({});
    expect(result.current).toEqual(['fr', 'en']);
  });

  it('returns both languages when English is on', async () => {
    const { result } = await renderHook(() => useContentLanguages());
    await publish({ secondaryLanguageEnabled: true });
    expect(result.current).toEqual(['fr', 'en']);
  });

  it('returns French only when English is off', async () => {
    const { result } = await renderHook(() => useContentLanguages());
    await publish({ secondaryLanguageEnabled: false });
    expect(result.current).toEqual(['fr']);
  });
});

describe('with English on', () => {
  it('shows both fields, the badge, and the switch', async () => {
    await render(
      <>
        <BilingualTextField
          id="t"
          label="Titre"
          fr=""
          en=""
          onChangeFr={() => undefined}
          onChangeEn={() => undefined}
        />
        <BilingualField id="p" label="Nom" fr="" en="" onChange={() => undefined} />
        <NoEnglishBadge missing />
        <LanguageSwitch />
      </>,
    );
    expect(screen.getByLabelText(/Titre.*anglais/i)).toBeTruthy();
    expect(screen.getByText('Pas d’anglais')).toBeTruthy();
    expect(screen.getByRole('radio', { name: /English|Anglais/i })).toBeTruthy();
  });
});

describe('with English off', () => {
  beforeEach(async () => {
    await publish({ secondaryLanguageEnabled: false });
  });

  it('BilingualTextField shows French only', async () => {
    await render(
      <BilingualTextField
        id="t"
        label="Titre"
        fr="Bonjour"
        en="Hello"
        onChangeFr={() => undefined}
        onChangeEn={() => undefined}
      />,
    );
    expect(screen.getByLabelText(/Titre.*français/i)).toBeTruthy();
    expect(screen.queryByLabelText(/anglais/i)).toBeNull();
    expect(screen.queryByDisplayValue('Hello')).toBeNull();
  });

  it('the studio-profile field shows French only', async () => {
    await render(<BilingualField id="p" label="Nom" fr="Bonjour" en="Hello" onChange={() => undefined} />);
    expect(screen.getByDisplayValue('Bonjour')).toBeTruthy();
    expect(screen.queryByDisplayValue('Hello')).toBeNull();
  });

  it('NoEnglishBadge renders nothing', async () => {
    await render(<NoEnglishBadge missing />);
    expect(screen.queryByText('Pas d’anglais')).toBeNull();
  });

  it('"Available in French only" renders nothing', async () => {
    await act(() => i18n.changeLanguage('en'));
    await render(<LocalizedText value={{ fr: 'Bonjour', en: null }} />);
    expect(screen.getByText('Bonjour')).toBeTruthy();
    expect(screen.queryByText('Available in French only')).toBeNull();
  });

  it('LanguageSwitch renders nothing', async () => {
    await render(<LanguageSwitch />);
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByLabelText(/langue/i)).toBeNull();
  });
});

describe('resolveOwnerText (FR-089a)', () => {
  it('English empty: a field with a built-in default returns the default', () => {
    expect(resolveOwnerText({ fr: 'Cours', en: '' }, 'Classes', 'en')).toBe('Classes');
    expect(resolveOwnerText({ fr: 'Cours', en: null }, 'Classes', 'en')).toBe('Classes');
  });

  it('English empty: any other field returns the French value', () => {
    expect(resolveOwnerText({ fr: 'Bienvenue', en: '  ' }, undefined, 'en')).toBe('Bienvenue');
  });

  it('English filled: returns the English value', () => {
    expect(resolveOwnerText({ fr: 'Cours', en: 'Lessons' }, 'Classes', 'en')).toBe('Lessons');
  });

  it('French empty and no default: returns null', () => {
    expect(resolveOwnerText({ fr: '', en: '' }, undefined, 'en')).toBeNull();
    expect(resolveOwnerText({ fr: '  ', en: null }, undefined, 'fr')).toBeNull();
  });

  it('French language returns the French value', () => {
    expect(resolveOwnerText({ fr: 'Cours', en: 'Lessons' }, 'Classes', 'fr')).toBe('Cours');
  });

  it('English off: always returns the French value', () => {
    expect(resolveOwnerText({ fr: 'Cours', en: 'Lessons' }, 'Classes', 'en', ['fr'])).toBe('Cours');
    expect(resolveOwnerText({ fr: 'Cours', en: '' }, 'Classes', 'en', ['fr'])).toBe('Cours');
  });
});
