import { beforeAll, describe, expect, it, jest } from '@jest/globals';
import { render, screen } from '@testing-library/react-native';

jest.mock('expo-router', () => ({
  useNavigation: () => null,
  router: { push: jest.fn() },
  Link: ({ children }: { children: unknown }) => children,
  usePathname: () => '/',
}));
jest.mock('uniwind', () => ({
  ...(jest.requireActual('uniwind') as object),
  Uniwind: { setTheme: jest.fn(), updateCSSVariables: jest.fn() },
}));

import { HeaderView } from '../../src/features/public-catalog/public-shell';
import { initI18n } from '../../src/i18n';

// Feature 010 (T150): the brand link has an accessible name while its skeleton shows, and no
// skeleton stays once the studio data failed to load.
beforeAll(async () => {
  await initI18n('fr');
});
const view = (props: { nameSettled?: boolean }) => (
  <HeaderView
    studioName=""
    items={[]}
    wide
    menuReady
    homeHref="/"
    renderItem={() => null}
    actions={() => null}
    {...props}
  />
);

describe('header brand without a name', () => {
  it('names the link "Accueil" while the skeleton shows', async () => {
    await render(view({}));
    expect(screen.getByTestId('studio-name-skeleton')).toBeTruthy();
    expect(screen.getByLabelText('Accueil')).toBeTruthy();
  });

  it('drops the skeleton once settled without a name, keeping the link name', async () => {
    await render(view({ nameSettled: true }));
    expect(screen.queryByTestId('studio-name-skeleton')).toBeNull();
    expect(screen.getByLabelText('Accueil')).toBeTruthy();
  });
});
