import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react-native';
import type { PassOffer } from '@iris/api-client';

import { initI18n } from '../../src/i18n';
import { HomePricing, useHomePricing } from '../../src/features/public-catalog/home-pricing';

// Feature 010 US8 (T058, T065): the home page's pricing section. FR-049.
const mockPush = jest.fn();
let mockOffers: PassOffer[] = [];
let mockSession: { status: string } = { status: 'signed-in' };

jest.mock('expo-router', () => ({
  router: { push: (p: unknown) => mockPush(p) },
  Link: ({ children }: { children: React.ReactElement }) => children,
}));
jest.mock('../../src/features/auth/current-user', () => ({ useSession: () => mockSession }));
jest.mock('../../src/preferences/language', () => ({ useLanguage: () => 'en' }));
let mockLoader: ((client: unknown, signal: AbortSignal) => Promise<unknown>) | null = null;
jest.mock('../../src/features/public-catalog/use-catalog-resource', () => ({
  useCatalogResource: (load: typeof mockLoader) => {
    mockLoader = load;
    return {
      status: 'success',
      data: { items: mockOffers },
      reload: () => undefined,
    };
  },
}));

const offer = (
  id: string,
  sessionCount: number,
  priceMinor: number,
  status: PassOffer['status'] = 'published',
): PassOffer => ({
  id,
  name: `Pass ${id}`,
  sessionCount,
  validityDays: 90,
  priceMinor,
  currency: 'EUR',
  status,
});

function Pricing({ tone = 'section' }: { tone?: 'surface' | 'section' }) {
  return <HomePricing tone={tone} pricing={useHomePricing()} />;
}

describe('useHomePricing enabled flag (T090)', () => {
  const fetchWith = async (enabled: boolean) => {
    const listPassOffers = jest.fn(async () => ({ items: [] }));
    function Probe() {
      useHomePricing(enabled);
      return null;
    }
    await render(<Probe />);
    await mockLoader?.({ listPassOffers }, new AbortController().signal);
    return listPassOffers;
  };

  it('fetches the offers when the pricing section is visible', async () => {
    expect(await fetchWith(true)).toHaveBeenCalledTimes(1);
  });

  it('does not fetch the offers when the pricing section is hidden', async () => {
    expect(await fetchWith(false)).not.toHaveBeenCalled();
  });
});

describe('HomePricing', () => {
  beforeEach(async () => {
    mockPush.mockClear();
    mockSession = { status: 'signed-in' };
    mockOffers = [];
    await initI18n('en');
  });

  it('caps a lone card to one grid column, left-aligned (T168)', async () => {
    mockOffers = [offer('a', 5, 5000)];
    await render(<Pricing />);
    const cls = String(screen.getByTestId('home-pricing-card-a').props.className).split(/\s+/);
    expect(cls).toContain('md:max-w-sm');
  });

  it('lets cards share the row when there are several (T168)', async () => {
    mockOffers = [offer('a', 5, 5000), offer('b', 10, 9000)];
    await render(<Pricing />);
    const cls = String(screen.getByTestId('home-pricing-card-a').props.className).split(/\s+/);
    expect(cls).not.toContain('md:max-w-sm');
    expect(cls).toContain('md:flex-1');
  });

  it('paints the band in the tone it is given', async () => {
    mockOffers = [offer('a', 5, 5000)];
    await render(<Pricing tone="surface" />);
    const c = String(screen.getByTestId('home-pricing').props.className);
    expect(c).toContain('bg-surface');
    expect(c).not.toContain('rounded-card');
  });

  it('renders nothing without a published offer', async () => {
    mockOffers = [offer('d1', 5, 5000, 'draft')];
    await render(<Pricing />);
    expect(screen.queryByTestId('home-pricing')).toBeNull();
    expect(screen.queryByText('Pricing')).toBeNull();
  });

  it('shows at most 3 cards and keeps the best value among them', async () => {
    mockOffers = [
      offer('a', 1, 2000),
      offer('b', 5, 9000),
      offer('c', 10, 15000),
      offer('d', 20, 20000),
      offer('e', 2, 3800),
    ];
    await render(<Pricing />);
    expect(screen.getByTestId('home-pricing')).toBeTruthy();
    expect(screen.getAllByTestId(/^offer-card-/)).toHaveLength(3);
    expect(screen.getByTestId('offer-card-d')).toBeTruthy();
    expect(screen.getAllByTestId('offer-best-value')).toHaveLength(1);
    expect(screen.getByTestId('home-pricing-more')).toBeTruthy();
    expect(String(screen.getByTestId('home-pricing-more').props.className).split(/\s+/)).toContain(
      'min-h-11',
    );
    expect(screen.getByTestId('home-pricing-more').props.accessibilityLabel).not.toMatch(/→/);
  });

  it('sends a signed-out visitor to sign-in with a return to the offer', async () => {
    mockSession = { status: 'signed-out' };
    mockOffers = [offer('a', 1, 2000), offer('b', 10, 15000)];
    await render(<Pricing />);
    expect(String(screen.getByTestId('offer-buy-a').props.className).split(/\s+/)).toContain(
      'h-11',
    );
    await fireEvent.press(screen.getByTestId('offer-buy-a'));
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/sign-in',
      params: { returnTo: '/pricing?offer=a' },
    });
  });

  it('opens the pricing page on the offer for a signed-in student', async () => {
    mockOffers = [offer('a', 1, 2000), offer('b', 10, 15000)];
    await render(<Pricing />);
    await fireEvent.press(screen.getByTestId('offer-buy-b'));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/pricing', params: { offer: 'b' } });
  });
});
