import { beforeAll, describe, expect, it, jest } from '@jest/globals';
import { render, screen } from '@testing-library/react-native';

// Feature 007 (T143, US10, FR-070): each public screen shows its title in the shared PageHeader,
// the one h1 of the screen, and keeps the document title through PageHead.
jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => ({
    studio: { name: 'Iris Yoga' },
    pages: [],
    presentation: null,
    timeZone: 'Europe/Paris',
    currency: 'EUR',
    appearance: null,
    appearanceSettled: true,
    loaded: true,
  }),
}));
jest.mock('../../src/features/appearance/published-appearance', () => ({
  ...jest.requireActual<object>('../../src/features/appearance/published-appearance'),
  usePublishedAppearance: () => ({ appearance: null, settled: true }),
}));
jest.mock('../../src/features/public-catalog/use-catalog-resource', () => ({
  useCatalogResource: () => ({ status: 'loading' }),
}));
jest.mock('../../src/features/public-catalog/page-head', () => ({ PageHead: () => null }));
jest.mock('expo-router', () => {
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return { router: { push: jest.fn() }, Link: Text, useLocalSearchParams: () => ({}) };
});

import { PageHeader } from '../../src/ui/page-header';
import NewsScreen from '../../app/(public)/news';
import TeachersScreen from '../../app/(public)/teachers/index';
import CancellationPolicyScreen from '../../app/(public)/legal/cancellation';
import PricingScreen from '../../app/(public)/pricing';
import AboutScreen from '../../app/(public)/about';
import TermsScreen from '../../app/(public)/legal/terms';
import ScheduleScreen from '../../app/(public)/schedule/index';
import { initI18n } from '../../src/i18n';

beforeAll(async () => {
  await initI18n('en');
});

const screens: [string, () => React.JSX.Element, string][] = [
  ['schedule', () => <ScheduleScreen />, 'Schedule'],
  ['teachers', () => <TeachersScreen />, 'Teachers'],
  ['news', () => <NewsScreen />, 'News'],
  ['pricing', () => <PricingScreen />, 'Pricing'],
  ['about', () => <AboutScreen />, 'About'],
  ['terms', () => <TermsScreen />, 'Terms of use'],
  ['cancellation policy', () => <CancellationPolicyScreen />, 'Cancellation policy'],
];

describe('public screens use the shared page header', () => {
  it.each(screens)('%s has one h1, inside the page header', async (_name, element, title) => {
    await render(element());
    const row = screen.getByTestId('page-header-row');
    const h1s = screen.getAllByRole('heading').filter((node) => node.props['aria-level'] === '1');
    expect(h1s).toHaveLength(1);
    expect(h1s[0]).toHaveTextContent(title);
    expect(row).toContainElement(h1s[0]);
  });

  it('the schedule header is the public variant, outside PublicContent (R13)', async () => {
    await render(<ScheduleScreen />);
    expect(screen.getByTestId('page-header-rule')).toBeTruthy();
    expect(screen.queryByTestId('public-content')).toBeNull();
  });

  it.each(screens)(
    '%s uses the public header, without PublicContent (R13)',
    async (_n, element) => {
      await render(element());
      expect(screen.getByTestId('page-header-rule')).toBeTruthy();
      expect(screen.queryByTestId('public-content')).toBeNull();
    },
  );

  it('the public variant has a primary rule above a display h1 and no sand fill (R13)', async () => {
    await render(<PageHeader variant="public" title="Schedule" description="All classes" />);
    const root = screen.getByTestId('page-header-row').parent?.props.className as string;
    expect(root).not.toContain('bg-section-bg');
    const rule = String(screen.getByTestId('page-header-rule').props.className);
    expect(rule).toContain('bg-primary');
    expect(rule).toContain('rounded-full');
    const h1 = screen.getByRole('heading');
    expect(h1).toHaveTextContent('Schedule');
    expect(String(h1.props.className)).toContain('font-display');
    expect(screen.getByText('All classes')).toBeTruthy();
  });

  it('the default variant keeps the sand header without a rule', async () => {
    await render(<PageHeader title="Admin" />);
    expect(screen.queryByTestId('page-header-rule')).toBeNull();
  });

  it('the default variant is filled with the page-header-bg role (T146)', async () => {
    await render(<PageHeader title="Admin" />);
    const root = String(screen.getByTestId('page-header-row').parent?.props.className);
    expect(root).toContain('bg-page-header-bg');
    expect(root).not.toContain('bg-section-bg');
  });

  it.each(screens)(
    '%s sets the public header on a page-header band (T146)',
    async (_n, element) => {
      await render(element());
      let node = screen.getByTestId('page-header-rule').parent;
      while (node && !String(node.props.className ?? '').includes('border-b')) node = node.parent;
      expect(String(node?.props.className)).toContain('bg-page-header-bg');
    },
  );
});
