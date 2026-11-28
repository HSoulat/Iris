import { beforeEach, describe, expect, it } from '@jest/globals';
import { render, renderHook, screen } from '@testing-library/react-native';
import { act } from 'react';

import { i18n, initI18n } from '../../src/i18n';
import { LocalizedText, useLocalized } from '../../src/i18n/localized-text';

// FR-052: English when present, otherwise French marked "Available in French only".

beforeEach(async () => {
  await initI18n('fr');
});

describe('useLocalized', () => {
  it('returns French in a French interface', async () => {
    const { result } = await renderHook(() => useLocalized({ fr: 'Bonjour', en: 'Hello' }));
    expect(result.current).toEqual({ text: 'Bonjour', lang: 'fr', isFallback: false });
  });

  it('returns English when the interface is English and English exists', async () => {
    await act(() => i18n.changeLanguage('en'));
    const { result } = await renderHook(() => useLocalized({ fr: 'Bonjour', en: 'Hello' }));
    expect(result.current).toEqual({ text: 'Hello', lang: 'en', isFallback: false });
  });

  it.each([null, '', '   '])('falls back to French when English is %p', async (en) => {
    await act(() => i18n.changeLanguage('en'));
    const { result } = await renderHook(() => useLocalized({ fr: 'Bonjour', en }));
    expect(result.current).toEqual({ text: 'Bonjour', lang: 'fr', isFallback: true });
  });
});

describe('LocalizedText', () => {
  it('tags fallback French and marks its language', async () => {
    await act(() => i18n.changeLanguage('en'));
    await render(<LocalizedText value={{ fr: 'Cours du soir', en: null }} />);
    expect(screen.getByText('Cours du soir').props.lang).toBe('fr');
    expect(screen.getByText('Available in French only')).toBeTruthy();
  });

  it('shows no tag when the translation exists', async () => {
    await act(() => i18n.changeLanguage('en'));
    await render(<LocalizedText value={{ fr: 'Cours du soir', en: 'Evening class' }} />);
    expect(screen.getByText('Evening class')).toBeTruthy();
    expect(screen.queryByText('Available in French only')).toBeNull();
  });
});
