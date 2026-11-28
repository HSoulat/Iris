import { beforeAll, describe, expect, it, jest } from '@jest/globals';
import { render, screen } from '@testing-library/react-native';

// Feature 007 (US10, WCAG 3.1.2, FR-070): a PageHeader title shown in its French fallback keeps
// `lang="fr"`, and the public not-found states keep the one h1 of the screen.
const mockResource: { current: { status: string; data?: unknown; error?: unknown } } = {
  current: { status: 'loading' },
};
jest.mock('../../src/features/public-catalog/use-catalog-resource', () => ({
  useCatalogResource: () => ({ ...mockResource.current, reload: jest.fn() }),
}));
jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => ({ timeZone: 'Europe/Paris', currency: 'EUR' }),
}));
jest.mock('../../src/features/public-catalog/page-head', () => ({ PageHead: () => null }));
jest.mock('../../src/features/notifications/use-live-updates', () => ({
  useLiveUpdates: () => undefined,
}));
jest.mock('../../src/features/auth/current-user', () => ({
  useSession: () => ({ status: 'signed-out' }),
}));
jest.mock('../../src/features/bookings/api', () => ({
  studentClient: () => ({}),
}));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), replace: jest.fn() },
  useLocalSearchParams: () => ({ classId: 'c1', slug: 'unknown' }),
}));

import { ApiError } from '@iris/api-client';

import ClassDetailScreen from '../../app/(public)/classes/[classId]';
import ContentPageScreen from '../../app/(public)/pages/[slug]';
import { initI18n } from '../../src/i18n';
import { PageHeader } from '../../src/ui/page-header';

beforeAll(async () => {
  await initI18n('en');
});

function expectOneH1() {
  const row = screen.getByTestId('page-header-row');
  const h1s = screen.getAllByRole('heading').filter((node) => node.props['aria-level'] === '1');
  expect(h1s).toHaveLength(1);
  expect(row).toContainElement(h1s[0]);
  return h1s[0];
}

describe('PageHeader language', () => {
  it('sets lang on the h1 when titleLang is given', async () => {
    await render(<PageHeader title="Cours du soir" titleLang="fr" />);
    expect(expectOneH1().props.lang).toBe('fr');
  });

  it('sets lang on the description when descriptionLang is given', async () => {
    await render(<PageHeader title="T" description="Débutant" descriptionLang="fr" />);
    expect(screen.getByText('Débutant').props.lang).toBe('fr');
  });

  it('renders lang="fr" on the class detail title shown in its French fallback', async () => {
    mockResource.current = {
      status: 'success',
      data: {
        teacher: null,
        item: {
          id: 'c1',
          title: { fr: 'Cours du soir', en: null },
          level: null,
          description: null,
          teacherId: 't1',
          teacherName: 'Ana',
          startsAt: '2030-01-01T18:00:00Z',
          endsAt: '2030-01-01T19:00:00Z',
          capacity: 10,
          availableCount: 5,
          status: 'scheduled',
          passEligible: false,
          priceMinor: 0,
          location: null,
        },
      },
    };
    await render(<ClassDetailScreen />);
    const h1 = expectOneH1();
    expect(h1).toHaveTextContent('Cours du soir');
    expect(screen.getByText('Cours du soir').props.lang).toBe('fr');
  });

  it('class detail uses the public header in bands, without PublicContent (R13)', async () => {
    await render(<ClassDetailScreen />);
    expect(screen.getByTestId('page-header-rule')).toBeTruthy();
    expect(screen.queryByTestId('public-content')).toBeNull();
  });
});

describe('custom pages (R13)', () => {
  it('the not-found state uses the public header in bands, without PublicContent', async () => {
    mockResource.current = {
      status: 'error',
      error: new ApiError('x', 404, { code: 'not_found' }),
    };
    await render(<ContentPageScreen />);
    expect(screen.getByTestId('page-header-rule')).toBeTruthy();
    expect(screen.queryByTestId('public-content')).toBeNull();
  });
});

describe('PageHeader focusableTitle', () => {
  it('keeps one level-1 heading named by the title, with a focusable trigger inside', async () => {
    await render(<PageHeader title="Long class name" titleLang="fr" focusableTitle />);
    const h1 = expectOneH1();
    expect(screen.getAllByRole('heading')).toHaveLength(1);
    expect(h1).toHaveTextContent('Long class name');
    const trigger = screen.getByText('Long class name');
    expect(trigger.props.tabIndex).toBe(0);
    expect(trigger.props.lang).toBe('fr');
    // The trigger repeats the h1 look; its own Text would otherwise reset to body size.
    expect(trigger.props.className).toEqual(expect.stringContaining('font-display'));
    expect(trigger.props.className).toEqual(expect.stringContaining('text-3xl'));
  });
});

describe('public not-found and error states keep the page header', () => {
  it('class detail, unknown id', async () => {
    mockResource.current = {
      status: 'error',
      error: new ApiError('x', 404, { code: 'not_found' }),
    };
    await render(<ClassDetailScreen />);
    expect(expectOneH1()).toHaveTextContent('This class is no longer available');
  });

  it('class detail, API error', async () => {
    mockResource.current = { status: 'error', error: new Error('boom') };
    await render(<ClassDetailScreen />);
    expect(expectOneH1()).toHaveTextContent('Class unavailable');
  });

  it('page, API error', async () => {
    mockResource.current = { status: 'error', error: new Error('boom') };
    await render(<ContentPageScreen />);
    expect(expectOneH1()).toHaveTextContent('Page unavailable');
  });

  it('page, unknown slug', async () => {
    mockResource.current = {
      status: 'error',
      error: new ApiError('x', 404, { code: 'not_found' }),
    };
    await render(<ContentPageScreen />);
    expect(expectOneH1()).toHaveTextContent('This page does not exist or is no longer published.');
  });
});
