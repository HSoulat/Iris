import { beforeAll, describe, expect, it, jest } from '@jest/globals';
import { render, screen } from '@testing-library/react-native';

// Feature 010 (T146, FR-022b): the preview passes the draft's role tokens (not only the 13 base
// tokens) to ScopedVariables, so a change of intensity redraws it, and its sample shows a
// page-title band, a section band and a highlighted card.
const mockVariables: Record<string, string>[] = [];
jest.mock('uniwind', () => ({
  ...jest.requireActual<object>('uniwind'),
  ScopedTheme: ({ children }: { children: React.ReactNode }) => children,
  ScopedVariables: ({
    variables,
    children,
  }: {
    variables: Record<string, string>;
    children: React.ReactNode;
  }) => {
    mockVariables.push(variables);
    return children;
  },
}));
jest.mock('../../src/features/public-catalog/public-shell', () => ({
  HeaderView: () => null,
  navItems: () => [],
}));
jest.mock('../../src/features/appearance/resolve-nav', () => ({ resolveNav: () => [] }));

jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
import { AppearancePreview } from '../../src/features/appearance/preview';
import { initI18n } from '../../src/i18n';

beforeAll(async () => {
  await initI18n('en');
});

const base = {
  surface: '#fff',
  primary: '#111111',
} as Record<string, string>;
const tokens = (pageHeader: string) =>
  ({
    light: {
      ...base,
      'page-header-bg': pageHeader,
      'section-bg': '#efece4',
      'card-highlight': '#fafafa',
    },
    dark: { ...base, 'page-header-bg': '#222222' },
  }) as never;

const props = { menu: [], sections: [], logoUrl: null, studioName: 'Iris', availableWidth: 600 };

describe('appearance preview roles (T146)', () => {
  it('passes the role tokens of the draft to ScopedVariables', async () => {
    mockVariables.length = 0;
    await render(<AppearancePreview {...props} tokens={tokens('#abcdef')} />);
    expect(mockVariables.some((v) => v['--color-page-header-bg'] === '#abcdef')).toBe(true);
    expect(mockVariables.some((v) => v['--color-card-highlight'] === '#fafafa')).toBe(true);
  });

  it('redraws with the new roles when the intensity changes the tokens', async () => {
    mockVariables.length = 0;
    const view = await render(<AppearancePreview {...props} tokens={tokens('#abcdef')} />);
    await view.rerender(<AppearancePreview {...props} tokens={tokens('#123456')} />);
    expect(mockVariables.at(-1)!['--color-page-header-bg']).toBeDefined();
    expect(mockVariables.some((v) => v['--color-page-header-bg'] === '#123456')).toBe(true);
  });

  it('shows a page-title band, a section band and a highlighted card in the sample', async () => {
    await render(<AppearancePreview {...props} tokens={tokens('#abcdef')} />);
    const cls = (id: string) => String(screen.getAllByTestId(id)[0]!.props.className);
    expect(cls('preview-page-title-band')).toContain('bg-page-header-bg');
    expect(cls('preview-section-band')).toContain('bg-section-bg');
    expect(cls('preview-highlight-card')).toContain('bg-card-highlight');
  });
});
