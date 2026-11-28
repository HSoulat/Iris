import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react-native';
import {
  ROLE_NAMES,
  type ContrastCheck,
  type PaletteResult,
  type PresetPalette,
} from '@iris/api-client';

import {
  ColourField,
  HUES,
  moveInGrid,
  parseHexColour,
  SHADES,
  SWATCHES,
} from '../../src/features/appearance/colour-field';
import { ColoursTab } from '../../src/features/appearance/colours-tab';
import { contrastKey, contrastMessage } from '../../src/features/appearance/contrast-messages';
import { cssVariables } from '../../src/features/appearance/published-appearance';
import { i18n, initI18n } from '../../src/i18n';
import en from '../../src/i18n/en.json';
import fr from '../../src/i18n/fr.json';

// Feature 005 (T030): colour codes, the swatch grid, and plain-language contrast messages.

function flat(tree: object, prefix = ''): Record<string, unknown> {
  return Object.entries(tree).reduce<Record<string, unknown>>((acc, [key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === 'object') Object.assign(acc, flat(value, path));
    else acc[path] = value;
    return acc;
  }, {});
}

// Every id the studio service can produce (services/studio/src/studio/domain/palette.py).
const TEXT = ['ink', 'muted', 'primary', 'accent', 'success', 'warning', 'danger'];
const BOUNDARY = ['input_border', 'primary', 'ring'];
const SERVER_IDS = ['light', 'dark'].flatMap((theme) => [
  ...TEXT.flatMap((token) => ['surface', 'card'].map((bg) => `${theme}.${token}.on_${bg}`)),
  `${theme}.on_primary.on_primary`,
  ...BOUNDARY.flatMap((token) =>
    ['surface', 'card'].map((bg) => `${theme}.${token}.boundary_on_${bg}`),
  ),
]);

beforeAll(async () => {
  await initI18n();
});

describe('colour codes', () => {
  it('normalises #rgb and #rrggbb and refuses anything else', () => {
    expect(parseHexColour('#ABC')).toBe('#aabbcc');
    expect(parseHexColour(' #1F5F7A ')).toBe('#1f5f7a');
    for (const value of ['red', '#12', '', '#12345678', '#gggggg']) {
      expect(parseHexColour(value)).toBeNull();
    }
  });

  it('keeps the last valid colour while showing an error', async () => {
    const onChange = jest.fn();
    await render(<ColourField id="main" label="Main colour" value="#3f6b55" onChange={onChange} />);
    const field = screen.getByDisplayValue('#3f6b55');
    await fireEvent.changeText(field, '#12');
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByText(i18n.t('branding.colour.invalid'))).toBeTruthy();
    await fireEvent.changeText(field, '#ABC');
    expect(onChange).toHaveBeenCalledWith('#aabbcc');
  });

  it('offers 72 named swatches navigable with the arrow keys', () => {
    expect(SWATCHES.flat()).toHaveLength(72);
    expect(new Set(SWATCHES.flat()).size).toBe(72);
    const keys = { fr: flat(fr), en: flat(en) };
    for (const hue of HUES) expect(keys.en[`branding.colour.hues.${hue}`]).toBeTruthy();
    for (const shade of SHADES) expect(keys.fr[`branding.colour.shades.${shade}`]).toBeTruthy();
    expect(moveInGrid(0, 'ArrowRight')).toBe(1);
    expect(moveInGrid(0, 'ArrowDown')).toBe(6);
    expect(moveInGrid(0, 'ArrowUp')).toBe(0);
    expect(moveInGrid(71, 'ArrowRight')).toBe(71);
  });
});

describe('contrast messages', () => {
  it('maps every server check id to a key in both languages', () => {
    expect(SERVER_IDS).toHaveLength(42);
    const keys = { fr: flat(fr), en: flat(en) };
    for (const id of SERVER_IDS) {
      const key = contrastKey(id);
      expect({ id, key }).toEqual({ id, key: expect.any(String) });
      expect(keys.fr[key as string]).toEqual(expect.any(String));
      expect(keys.en[key as string]).toEqual(expect.any(String));
    }
  });

  it('names the theme and the background', async () => {
    await i18n.changeLanguage('en');
    const check: ContrastCheck = {
      id: 'dark.primary.on_card',
      theme: 'dark',
      foreground: 'primary',
      background: 'card',
      ratio: 2.1,
      required: 4.5,
      passes: false,
    };
    expect(contrastMessage(check, i18n.t)).toBe(
      'Links and headings are hard to read on cards in dark mode.',
    );
    await i18n.changeLanguage('fr');
    expect(
      contrastMessage({ ...check, id: 'light.on_primary.on_primary', theme: 'light' }, i18n.t),
    ).toBe('Le texte des boutons est difficile à lire sur cette couleur en mode clair.');
  });
});

// Feature 007 (T135, editor side): role-pair check ids, and the Colours tab controls.

const SOFT = [
  'primary_soft',
  'accent_soft',
  'secondary_soft',
  'page_header_bg',
  'section_bg',
  'card_highlight',
];
const BADGES = ['info', 'success', 'warning', 'danger'];
const ROLE_IDS = ['light', 'dark'].flatMap((theme) => [
  `${theme}.header_ink.on_header_bg`,
  `${theme}.footer_ink.on_footer_bg`,
  ...SOFT.map((bg) => `${theme}.ink.on_${bg}`),
  ...BADGES.map((name) => `${theme}.badge_${name}_ink.on_badge_${name}_bg`),
  `${theme}.menu_icon.boundary_on_surface`,
  `${theme}.menu_icon.boundary_on_card`,
]);

describe('role contrast messages', () => {
  it('maps every role-pair check id to a key in both languages', () => {
    const keys = { fr: flat(fr), en: flat(en) };
    for (const id of ROLE_IDS) {
      const key = contrastKey(id);
      expect({ id, key }).toEqual({ id, key: expect.any(String) });
      expect(keys.fr[key as string]).toEqual(expect.any(String));
      expect(keys.en[key as string]).toEqual(expect.any(String));
      const background = id.split('.')[2].replace(/^(boundary_)?on_/, '');
      expect(keys.fr[`branding.contrast.background.${background}`]).toEqual(expect.any(String));
      expect(keys.en[`branding.contrast.background.${background}`]).toEqual(expect.any(String));
    }
  });

  it('names the failing pair in plain language', async () => {
    await i18n.changeLanguage('en');
    const check: ContrastCheck = {
      id: 'dark.header_ink.on_header_bg',
      theme: 'dark',
      foreground: 'header-ink',
      background: 'header-bg',
      ratio: 2,
      required: 4.5,
      passes: false,
    };
    expect(contrastMessage(check, i18n.t)).toBe(
      'Header text is hard to read on the header colour in dark mode.',
    );
  });
});

const PRESETS: PresetPalette[] = [
  {
    id: 'iris',
    name: { fr: 'Iris', en: 'Iris' },
    main: '#3f6b55',
    accent: '#ad5337',
    secondary: '#7d6a46',
  },
  {
    id: 'ocean',
    name: { fr: 'Océan', en: 'Ocean' },
    main: '#1f5f7a',
    accent: '#c2410c',
    secondary: '#4a7c59',
  },
];

function result(overrides: Partial<PaletteResult> = {}): PaletteResult {
  return {
    palette: { kind: 'custom', main: '#3f6b55', accent: '#ad5337' },
    main: '#3f6b55',
    accent: '#ad5337',
    tokens: { light: {}, dark: {} } as PaletteResult['tokens'],
    checks: [],
    passes: true,
    suggestions: {},
    ...overrides,
  };
}

const FAILING: ContrastCheck = {
  id: 'light.header_ink.on_header_bg',
  theme: 'light',
  foreground: 'header-ink',
  background: 'header-bg',
  ratio: 2.4,
  required: 4.5,
  passes: false,
};

async function mountTab(props: Partial<React.ComponentProps<typeof ColoursTab>> = {}) {
  const onChange = jest.fn();
  const onColoursChange = jest.fn();
  await i18n.changeLanguage('en');
  await render(
    <ColoursTab
      palette={{ kind: 'custom', main: '#3f6b55', accent: '#ad5337' }}
      colours={{
        secondaryColor: null,
        colorIntensity: 'balanced',
        headerColor: 'neutral',
        footerColor: 'neutral',
      }}
      presets={PRESETS}
      preview={result()}
      onChange={onChange}
      onColoursChange={onColoursChange}
      {...props}
    />,
  );
  return { onChange, onColoursChange };
}

describe('Colours tab (feature 007)', () => {
  it('sets the intensity from a toggle with a one-line description for each level', async () => {
    const { onColoursChange } = await mountTab();
    for (const level of ['subtle', 'balanced', 'vivid']) {
      expect(
        screen.getByText(
          new RegExp(i18n.t(`branding.colours.intensity.${level}Hint`).replace('.', '\\.')),
        ),
      ).toBeTruthy();
    }
    await fireEvent.press(screen.getByLabelText(i18n.t('branding.colours.intensity.vivid')));
    expect(onColoursChange).toHaveBeenCalledWith({ colorIntensity: 'vivid' });
  });

  it('leaves the secondary colour empty (derived) until the owner picks one', async () => {
    const { onColoursChange } = await mountTab({
      preview: result({
        tokens: { light: { secondary: '#8a6d3b' }, dark: {} } as PaletteResult['tokens'],
      }),
    });
    expect(screen.getByText(i18n.t('branding.colours.secondaryDerived'))).toBeTruthy();
    await fireEvent.press(screen.getByText(i18n.t('branding.colours.secondaryChoose')));
    expect(onColoursChange).toHaveBeenCalledWith({ secondaryColor: '#8a6d3b' });
  });

  it('edits the secondary colour by code and can derive it again', async () => {
    const { onColoursChange } = await mountTab({
      colours: {
        secondaryColor: '#8a6d3b',
        colorIntensity: 'balanced',
        headerColor: 'neutral',
        footerColor: 'neutral',
      },
    });
    await fireEvent.changeText(screen.getByDisplayValue('#8a6d3b'), '#ABC');
    expect(onColoursChange).toHaveBeenCalledWith({ secondaryColor: '#aabbcc' });
    await fireEvent.press(screen.getByText(i18n.t('branding.colours.secondaryClear')));
    expect(onColoursChange).toHaveBeenCalledWith({ secondaryColor: null });
  });

  it('shows the header and footer choices', async () => {
    await mountTab({
      colours: {
        secondaryColor: null,
        colorIntensity: 'vivid',
        headerColor: 'main',
        footerColor: 'secondary',
      },
    });
    expect(screen.getByText(i18n.t('branding.colours.header'))).toBeTruthy();
    expect(screen.getByText(i18n.t('branding.colours.footer'))).toBeTruthy();
    expect(screen.getAllByText(i18n.t('branding.colours.choice.main')).length).toBeGreaterThan(0);
    expect(screen.getAllByText(i18n.t('branding.colours.choice.secondary')).length).toBeGreaterThan(
      0,
    );
  });

  it('chooses a preset together with its secondary colour', async () => {
    const { onChange } = await mountTab();
    await fireEvent.press(screen.getByLabelText('Ocean'));
    expect(onChange).toHaveBeenCalledWith(
      { kind: 'preset', presetId: 'ocean' },
      { secondaryColor: '#4a7c59' },
    );
  });

  it('shows a pass as text and a failure as text with an icon, and offers the nearest shade', async () => {
    const { onColoursChange } = await mountTab({
      colours: {
        secondaryColor: '#8a6d3b',
        colorIntensity: 'balanced',
        headerColor: 'main',
        footerColor: 'neutral',
      },
      preview: result({ checks: [FAILING], passes: false, suggestions: { secondary: '#6b5430' } }),
    });
    expect(
      screen.getByText(/Header text is hard to read on the header colour in light mode\./),
    ).toBeTruthy();
    expect(screen.getByText(i18n.t('branding.contrast.failedLabel'))).toBeTruthy();
    expect(screen.queryByText(i18n.t('branding.contrast.allPass'))).toBeNull();
    await fireEvent.press(screen.getByText('Use #6b5430 as the secondary colour'));
    expect(onColoursChange).toHaveBeenCalledWith({ secondaryColor: '#6b5430' });
  });

  it('says in words that every combination passes', async () => {
    await mountTab();
    expect(screen.getByText(i18n.t('branding.contrast.allPass'))).toBeTruthy();
  });
});

// Feature 007 (T135, T139): the shells use the role tokens; the Iris defaults equal today's values.
describe('colour roles in the shells', () => {
  const root = join(__dirname, '..', '..');
  const source = (path: string) => readFileSync(join(root, path), 'utf8');
  const line = (text: string, needle: string) =>
    text.split('\n').find((l) => l.includes(needle)) ?? '';

  it('puts the header colours on the public header and the footer colours on the footer', () => {
    const shell = source('src/features/public-catalog/public-shell.tsx');
    expect(line(shell, 'role="banner"')).toContain('bg-header-bg');
    expect(line(shell, 'role="contentinfo"')).toContain('bg-footer-bg');
    expect(shell).toContain('text-header-ink');
    expect(shell).toContain('text-footer-ink');
  });

  it('draws the focus ring of footer links in the footer ink, not the ring colour (US9)', () => {
    // `ring` equals the footer green in the light default, so the shared ring would be invisible.
    const shell = source('src/features/public-catalog/public-shell.tsx');
    const footer = shell.slice(
      shell.indexOf('const Footer = memo'),
      shell.indexOf('function AnnouncementBar'),
    );
    expect(footer).toContain('FOOTER_LINK_FOCUS');
    expect(footer).not.toMatch(/[^_]LINK_FOCUS/);
    const focus = source('src/ui/link-focus.ts');
    expect(focus).toMatch(/FOOTER_LINK_FOCUS[\s\S]*focus-visible:outline-footer-ink/);
  });

  it('puts the header colours on the admin top bar', () => {
    const admin = source('app/(admin)/admin/_layout.tsx');
    expect(admin).toContain('bg-header-bg');
    expect(admin).toContain('text-header-ink');
  });

  it('keeps every role token in global.css, light and dark, with the subtle alias values', () => {
    const css = source('global.css');
    const block = (variant: string) => {
      const start = css.indexOf(`@variant ${variant}`);
      return css.slice(start, css.indexOf('}', start));
    };
    for (const variant of ['light', 'dark']) {
      const text = block(variant);
      const value = (name: string) => new RegExp(`--color-${name}:\\s*([^;]+);`).exec(text)?.[1];
      for (const role of ROLE_NAMES) expect(value(role)).toBeTruthy();
      // 010: the Iris secondary, footer, page header and section roles are literal values
      // (research R11), pinned by tokens-contrast.test.ts and the studio palette parity test.
      const alias: Record<string, string> = {
        'primary-soft': 'card',
        'accent-soft': 'card',
        'card-highlight': 'card',
        'header-bg': 'surface',
        'header-ink': 'ink',
        'menu-icon': 'ink',
        'badge-info-bg': 'card',
        'badge-info-ink': 'primary',
        'badge-success-bg': 'card',
        'badge-success-ink': 'success',
        'badge-warning-bg': 'card',
        'badge-warning-ink': 'warning',
        'badge-danger-bg': 'card',
        'badge-danger-ink': 'danger',
      };
      for (const [role, token] of Object.entries(alias)) expect(value(role)).toBe(value(token));
    }
  });

  it('hands published role tokens to the CSS variables like the 13 tokens', () => {
    const light = Object.fromEntries(ROLE_NAMES.map((name) => [name, '#112233']));
    const variables = cssVariables(
      { light: { surface: '#faf7f2', ...light }, dark: {} } as never,
      'light',
    );
    expect(variables['--color-header-bg']).toBe('#112233');
    expect(variables['--color-surface']).toBe('#faf7f2');
    // A published appearance from before 007 has no role tokens: nothing is overwritten.
    const plain = cssVariables({ light: { surface: '#fff' }, dark: {} } as never, 'light');
    expect(Object.keys(plain).filter((key) => key.includes('header'))).toEqual([]);
  });
});
