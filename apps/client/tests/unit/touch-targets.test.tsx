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
import { AppearanceControl, LanguageSwitch } from '../../src/preferences/controls';
import { buttonVariants } from '../../src/ui/button';

// Feature 010 (T166): every target on the public pages is at least 44 px tall.
const flat = (node: { props: { className?: string } }) =>
  String(node.props.className ?? '').split(/\s+/);

beforeAll(async () => {
  await initI18n('fr');
});

describe('Button touch sizes', () => {
  it('"touch" is 44 px tall on every breakpoint', () => {
    const cls = buttonVariants({ size: 'touch' }).split(/\s+/);
    expect(cls).toContain('h-11');
    expect(cls.some((c) => /^sm:h-/.test(c))).toBe(false);
  });

  it('"touchIcon" is a 44 px square', () => {
    const cls = buttonVariants({ size: 'touchIcon' }).split(/\s+/);
    expect(cls).toContain('h-11');
    expect(cls).toContain('w-11');
    expect(cls.some((c) => /^sm:/.test(c))).toBe(false);
  });
});

describe('header targets', () => {
  const view = (wide: boolean) => (
    <HeaderView
      studioName="Studio"
      items={[]}
      wide={wide}
      menuReady
      homeHref="/"
      renderItem={() => null}
      actions={() => null}
    />
  );

  it('gives the brand link a 44 px minimum height', async () => {
    await render(view(true));
    expect(flat(screen.getByTestId('header-brand'))).toContain('min-h-11');
  });

  it('makes the menu button 44 px', async () => {
    await render(view(false));
    const button = screen.getByLabelText('Ouvrir le menu');
    expect(flat(button)).toContain('h-[44px]');
    expect(flat(button)).toContain('w-[44px]');
  });

  it('makes the Appearance button 44 px', async () => {
    await render(<AppearanceControl />);
    expect(flat(screen.getByRole('button', { name: /Apparence/ }))).toContain('h-11');
  });

  it('keeps the language options 44 px on desktop too', async () => {
    await render(<LanguageSwitch />);
    const option = screen.getByLabelText('English');
    expect(flat(option)).toContain('h-11');
    expect(flat(option)).toContain('sm:h-11');
    expect(flat(option)).not.toContain('sm:h-9');
  });
});
