import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { act } from 'react';
import { Uniwind } from 'uniwind';

import { i18n, initI18n } from '../../src/i18n';
import { getAppearance, setAppearance } from '../../src/preferences/appearance';
import { AppearanceControl, LanguageSwitch } from '../../src/preferences/controls';
import { getLanguage, setLanguage } from '../../src/preferences/language';
import type { KeyValueStorage } from '../../src/preferences/storage';

jest.mock('uniwind', () => ({
  ...(jest.requireActual('uniwind') as object),
  Uniwind: { setTheme: jest.fn() },
}));

const noStorage: KeyValueStorage = { getItem: () => null, setItem: () => undefined };

beforeEach(async () => {
  await initI18n('fr');
  setAppearance('system', noStorage);
  await setLanguage('fr', noStorage);
  jest.mocked(Uniwind.setTheme).mockClear();
});

describe('AppearanceControl (FR-037)', () => {
  it('names itself and the current choice', async () => {
    await render(<AppearanceControl />);
    expect(screen.getByRole('button', { name: 'Apparence : Automatique' })).toBeTruthy();
  });

  it('follows the current choice when it changes', async () => {
    // Opening the menu needs native layout measurement, which Jest cannot run; the Playwright
    // theme suite opens it on web and checks the three options and the checked one (T116).
    await render(<AppearanceControl />);
    await act(async () => {
      setAppearance('dark', noStorage);
    });
    expect(getAppearance()).toBe('dark');
    expect(Uniwind.setTheme).toHaveBeenLastCalledWith('dark');
    expect(screen.getByRole('button', { name: 'Apparence : Sombre' })).toBeTruthy();
  });
});

describe('LanguageSwitch (FR-047, FR-050)', () => {
  it('is named "Langue" and switches the interface in place', async () => {
    await render(<LanguageSwitch />);
    expect(screen.getByLabelText('Langue')).toBeTruthy();
    await act(async () => {
      fireEvent.press(screen.getByLabelText('English'));
    });
    expect(getLanguage()).toBe('en');
    expect(i18n.language).toBe('en');
    expect(screen.getByLabelText('Language')).toBeTruthy();
  });
});

describe('LanguageSwitch look (T143)', () => {
  const hidden = { includeHiddenElements: true };
  const flat = (node: { props: { className?: string } }) => node.props.className ?? '';

  it('marks the current language with the bar and the semibold face, without grey fill', async () => {
    await render(<LanguageSwitch />);
    expect(screen.getByTestId('language-current-fr', hidden)).toBeTruthy();
    expect(screen.queryByTestId('language-current-en', hidden)).toBeNull();
    const fr = screen.getByText('FR');
    expect(flat(fr)).toContain('font-sans-semibold');
    expect(flat(screen.getByText('EN'))).not.toContain('font-sans-semibold');
    const item = screen.getByLabelText('Français');
    expect(flat(item)).not.toContain('bg-divider');
    expect(flat(item)).not.toContain('border-input-border');
    expect(flat(screen.getByTestId('language-current-fr', hidden))).toContain('bg-primary');
  });

  it('moves the bar when the language changes', async () => {
    await render(<LanguageSwitch />);
    await act(async () => {
      fireEvent.press(screen.getByLabelText('English'));
    });
    expect(screen.getByTestId('language-current-en', hidden)).toBeTruthy();
    expect(screen.queryByTestId('language-current-fr', hidden)).toBeNull();
  });

  it('uses the header ink in the header tone', async () => {
    await render(<LanguageSwitch tone="header" />);
    expect(flat(screen.getByText('FR'))).toContain('text-header-ink');
    expect(flat(screen.getByTestId('language-current-fr', hidden))).toContain('bg-header-ink');
  });
});
