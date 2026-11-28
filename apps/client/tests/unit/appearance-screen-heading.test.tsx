import { beforeAll, describe, expect, it, jest } from '@jest/globals';
import { render, screen, within } from '@testing-library/react-native';

// Feature 007 (US10 follow-up): the appearance screen's only h1 comes from the page header.
jest.mock('expo-router', () => ({ router: { replace: jest.fn() } }));
jest.mock('../../src/features/appearance/use-appearance-editor', () => ({
  useAppearanceEditor: () => ({
    editor: {
      draft: { logo: null, icon: null, tokens: {}, contrastPasses: true },
      published: null,
      presets: [],
      hasPrevious: false,
      hasUnpublishedChanges: false,
    },
    edits: {
      menu: [],
      footer: {},
      homeSections: [],
      palette: {},
      colours: {},
      announcement: {},
    },
    preview: null,
    saveStatus: 'idle',
    busy: false,
    conflict: false,
    stepUp: false,
    loadFailed: false,
    problem: null,
  }),
}));
jest.mock('../../src/features/appearance/preview', () => ({ AppearancePreview: () => null }));
jest.mock('../../src/features/appearance/colours-tab', () => ({ ColoursTab: () => null }));
jest.mock('../../src/features/appearance/header-tab', () => ({ HeaderTab: () => null }));
jest.mock('../../src/features/appearance/footer-tab', () => ({ FooterTab: () => null }));
jest.mock('../../src/features/appearance/home-tab', () => ({ HomeTab: () => null }));
jest.mock('../../src/features/appearance/brand-tab', () => ({ BrandTab: () => null }));
jest.mock('../../src/features/appearance/published-appearance', () => ({
  ...(jest.requireActual('../../src/features/appearance/published-appearance') as object),
  useStudioName: () => 'Studio',
}));
jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => ({ studio: { name: 'Studio' }, timeZone: 'Europe/Paris' }),
}));
jest.mock('../../src/ui/toast', () => ({ useToast: () => ({ show: jest.fn() }) }));

import AppearanceScreen from '../../app/(admin)/admin/appearance/index';
import { initI18n } from '../../src/i18n';

beforeAll(async () => {
  await initI18n('en');
});

const h1s = () =>
  screen.getAllByRole('heading').filter((node) => String(node.props['aria-level']) === '1');

describe('Appearance screen heading', () => {
  it('has exactly one h1, inside the page header row', async () => {
    await render(<AppearanceScreen />);
    expect(h1s()).toHaveLength(1);
    expect(
      within(screen.getByTestId('page-header-row')).getByRole('heading', { name: 'Appearance' }),
    ).toBeTruthy();
  });
});
