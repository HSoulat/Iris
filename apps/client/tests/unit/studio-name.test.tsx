import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';

jest.mock('expo-router', () => ({
  useNavigation: () => null,
  router: { push: jest.fn() },
  Link: () => null,
  usePathname: () => '/',
}));
jest.mock('uniwind', () => ({
  ...(jest.requireActual('uniwind') as object),
  Uniwind: { setTheme: jest.fn(), updateCSSVariables: jest.fn() },
}));

// Feature 007 (T060, US11): the studio name is never a placeholder. It is '' while unknown,
// and the settings store (boot block or /api/v1/appearance) or the studio query supplies it.
import {
  loadPublishedAppearance,
  resetPublishedAppearanceForTests,
  useStudioName,
} from '../../src/features/appearance/published-appearance';
import { HeaderView } from '../../src/features/public-catalog/public-shell';
import { StudioNameText } from '../../src/features/appearance/studio-name';

function Probe({ fallback }: { fallback?: string | null }) {
  return <Text testID="name">{`[${useStudioName(fallback)}]`}</Text>;
}

describe('useStudioName', () => {
  beforeEach(() => {
    process.env.EXPO_PUBLIC_API_BASE_URL = 'https://iris.test';
    delete (globalThis as { __IRIS_BOOT__?: unknown }).__IRIS_BOOT__;
    resetPublishedAppearanceForTests();
  });
  afterEach(() => {
    delete (globalThis as { __IRIS_BOOT__?: unknown }).__IRIS_BOOT__;
    resetPublishedAppearanceForTests();
  });

  it('is empty while unknown and never "Iris"', async () => {
    await render(<Probe />);
    expect(screen.getByTestId('name').props.children).toBe('[]');
  });

  it('uses the studio query name when the store has none', async () => {
    await render(<Probe fallback="Studio Lune" />);
    expect(screen.getByTestId('name').props.children).toBe('[Studio Lune]');
  });

  it('uses the name loaded into the store', async () => {
    const fetcher = (async () =>
      new Response(
        JSON.stringify({
          isDefault: true,
          version: 1,
          tokens: { light: {}, dark: {} },
          menu: [],
          homeSections: [],
          studioName: 'Studio Soleil',
          secondaryLanguageEnabled: true,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )) as typeof fetch;
    await render(<Probe fallback="Other" />);
    await act(async () => {
      await loadPublishedAppearance({ fetcher });
    });
    expect(screen.getByTestId('name').props.children).toBe('[Studio Soleil]');
  });
});

describe('StudioNameText', () => {
  it('shows a skeleton, not "Iris", while the name is unknown', async () => {
    await render(<StudioNameText name="" />);
    expect(screen.getByTestId('studio-name-skeleton')).toBeTruthy();
    expect(screen.queryByText('Iris')).toBeNull();
  });

  it('shows the name once known', async () => {
    await render(<StudioNameText name="Studio Lune" />);
    expect(screen.getByText('Studio Lune')).toBeTruthy();
  });

  it('renders no header with "Iris" while the name is unknown', async () => {
    await render(
      <HeaderView
        studioName=""
        logoUrl={null}
        items={[]}
        wide
        menuReady
        renderItem={() => null}
        actions={() => null}
      />,
    );
    expect(screen.queryByText('Iris')).toBeNull();
    expect(screen.getByTestId('studio-name-skeleton')).toBeTruthy();
  });
});
