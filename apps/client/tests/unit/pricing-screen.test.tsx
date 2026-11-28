import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { PortalHost } from '@rn-primitives/portal';
import { fireEvent, render, screen } from '@testing-library/react-native';
import type { PassOffer } from '@iris/api-client';

import { initI18n } from '../../src/i18n';
import { formatMoney } from '../../src/i18n/format';
import PricingScreen from '../../app/(public)/pricing';

// Feature 010 US8 (T058): the pricing page. FR-040 to FR-044, FR-050.
const mockPush = jest.fn();
const mockSetParams = jest.fn();
const mockBuy = jest.fn();
let mockParams: Record<string, string> = {};
let mockOffers: PassOffer[] = [];
let mockSession: { status: string } = { status: 'signed-in' };
let mockClassPrices: (number | undefined)[] = [];
let mockClassesStatus: 'loading' | 'success' = 'success';

jest.mock('expo-router', () => ({
  router: { push: (p: unknown) => mockPush(p), setParams: (p: unknown) => mockSetParams(p) },
  useLocalSearchParams: () => mockParams,
  Link: ({ children }: { children: React.ReactElement }) => children,
}));
jest.mock('../../src/features/auth/current-user', () => ({ useSession: () => mockSession }));
jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => ({ currency: 'EUR', timeZone: 'Europe/Paris' }),
}));
jest.mock('../../src/preferences/language', () => ({ useLanguage: () => 'en' }));
jest.mock('../../src/features/public-catalog/page-head', () => ({ PageHead: () => null }));
jest.mock('../../src/features/commerce/use-pass-purchase', () => ({
  usePassPurchase: () => ({ buy: mockBuy, failed: false }),
}));
jest.mock('../../src/features/public-catalog/use-catalog-resource', () => ({
  // Tell the two loads apart by the client method each one calls.
  useCatalogResource: (load: (client: unknown, signal: AbortSignal) => unknown) => {
    let method = '';
    const probe = new Proxy(
      {},
      {
        get: (_t, name: string) => () => {
          method = name;
          return Promise.resolve();
        },
      },
    );
    void load(probe, new AbortController().signal);
    const items =
      method === 'getClasses'
        ? mockClassPrices.map((priceMinor, i) => ({ id: `c${i}`, priceMinor }))
        : mockOffers;
    if (method === 'getClasses' && mockClassesStatus === 'loading') {
      return { status: 'loading', reload: () => undefined };
    }
    return { status: 'success', data: { items }, reload: () => undefined };
  },
}));

const offer = (id: string, name: string, sessionCount: number, priceMinor: number): PassOffer => ({
  id,
  name,
  sessionCount,
  validityDays: 90,
  priceMinor,
  currency: 'EUR',
  status: 'published',
});

describe('PricingScreen', () => {
  beforeEach(async () => {
    mockPush.mockClear();
    mockSetParams.mockClear();
    mockBuy.mockClear();
    mockParams = {};
    mockSession = { status: 'signed-in' };
    mockClassPrices = [];
    mockClassesStatus = 'success';
    mockOffers = [offer('o1', 'Single pass', 1, 2000), offer('o10', 'Ten pass', 10, 15000)];
    await initI18n('en');
  });

  const view = () =>
    render(
      <>
        <PricingScreen />
        <PortalHost />
      </>,
    );

  it('shows a card per offer with price, practices, validity and per-practice price', async () => {
    await view();
    expect(screen.getByTestId('offer-card-o1')).toBeTruthy();
    expect(screen.getByTestId('offer-card-o10')).toBeTruthy();
    expect(screen.getByText('Ten pass')).toBeTruthy();
    expect(screen.getByText(formatMoney(15000, 'EUR', 'en'))).toBeTruthy();
    expect(screen.getByText('10 classes')).toBeTruthy();
    expect(screen.getAllByText('Valid 90 days').length).toBe(2);
    expect(screen.getByText(`${formatMoney(1500, 'EUR', 'en')} per class`)).toBeTruthy();
  });

  it('tags exactly the best value offer with text', async () => {
    await view();
    expect(screen.getAllByTestId('offer-best-value')).toHaveLength(1);
    expect(screen.getByText('Best value')).toBeTruthy();
    expect(screen.getByTestId('offer-best-value').props.className).toContain('bg-secondary');
  });

  it('shows no tag for a single offer', async () => {
    mockOffers = [offer('o1', 'Single pass', 1, 2000)];
    await view();
    expect(screen.queryByTestId('offer-best-value')).toBeNull();
  });

  it('shows the single-class and cancellation notes', async () => {
    await view();
    expect(screen.getByTestId('pricing-single-class')).toBeTruthy();
    expect(screen.getByTestId('pricing-cancellation')).toBeTruthy();
  });

  it('holds the cards and the links under them until the classes have loaded (T177)', async () => {
    // Offers arrived, classes still loading: nothing may render that the classes would move.
    mockClassesStatus = 'loading';
    await view();
    expect(screen.queryByTestId('offer-card-o1')).toBeNull();
    expect(screen.queryByTestId('pricing-cancellation')).toBeNull();
    expect(screen.queryByTestId('pricing-single-class')).toBeNull();
    expect(screen.getByRole('progressbar')).toBeTruthy();
  });

  it('shows the empty state without an offer', async () => {
    mockOffers = [];
    await view();
    expect(screen.getByText('No passes are on offer right now.')).toBeTruthy();
    expect(screen.queryByTestId('offer-card-o1')).toBeNull();
  });

  it('does not list a draft offer', async () => {
    mockOffers = [...mockOffers, { ...offer('d1', 'Draft pass', 5, 5000), status: 'draft' }];
    await view();
    expect(screen.queryByTestId('offer-card-d1')).toBeNull();
  });

  it('sends a signed-out visitor to sign-in with a return to the offer', async () => {
    mockSession = { status: 'signed-out' };
    await view();
    await fireEvent.press(screen.getByTestId('offer-buy-o10'));
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/sign-in',
      params: { returnTo: '/pricing?offer=o10' },
    });
    expect(mockBuy).not.toHaveBeenCalled();
  });

  it('puts the offer in the URL when a signed-in student presses buy', async () => {
    await view();
    await fireEvent.press(screen.getByTestId('offer-buy-o10'));
    expect(mockSetParams).toHaveBeenCalledWith({ offer: 'o10' });
    expect(mockBuy).not.toHaveBeenCalled();
  });

  it('opens the confirmation for the offer parameter and starts no checkout', async () => {
    mockParams = { offer: 'o10' };
    await view();
    expect(screen.getByText(`Buy Ten pass for ${formatMoney(15000, 'EUR', 'en')}?`)).toBeTruthy();
    expect(mockBuy).not.toHaveBeenCalled();
  });

  it('starts the checkout only once the student confirms', async () => {
    mockParams = { offer: 'o10' };
    await view();
    await fireEvent.press(screen.getByText('Confirm purchase'));
    expect(mockBuy).toHaveBeenCalledWith('o10');
  });

  it('opens no confirmation for an unknown offer', async () => {
    mockParams = { offer: 'nope' };
    await view();
    expect(screen.queryByText('Confirm purchase')).toBeNull();
  });

  it('offers a voucher from the confirmation and opens the voucher screen for the offer', async () => {
    mockParams = { offer: 'o10' };
    await view();
    await fireEvent.press(screen.getByTestId('pricing-have-voucher'));
    expect(mockSetParams).toHaveBeenCalledWith({ offer: '' });
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/vouchers/apply',
      params: { purchaseType: 'session_pass', purchaseReference: 'o10' },
    });
    expect(mockBuy).not.toHaveBeenCalled();
  });

  it('goes h1 to h2 for the offer titles, with no skipped level (T152)', async () => {
    mockClassPrices = [500];
    await view();
    const found = screen.getAllByRole('heading').map((n) => Number(n.props['aria-level']));
    expect(found[0]).toBe(1);
    expect(found.slice(1).every((l) => l === 2)).toBe(true);
    expect(screen.getByText('Ten pass').props['aria-level']).toBe('2');
    expect(screen.getByText('Single class').props['aria-level']).toBe('2');
  });

  it('uses an h2 for the empty state (T152)', async () => {
    mockOffers = [];
    await view();
    expect(screen.getByText('No passes are on offer right now.').props['aria-level']).toBe('2');
  });

  describe('single-class price card (T153)', () => {
    it('shows "from" the lowest paid price, ignoring free classes', async () => {
      mockClassPrices = [1800, 0, 500, undefined, 1200];
      await view();
      const card = screen.getByTestId('pricing-single-class');
      expect(screen.getByText('Single class')).toBeTruthy();
      expect(screen.getByText(`from ${formatMoney(500, 'EUR', 'en')}`)).toBeTruthy();
      expect(card.props.className).not.toContain('border-primary');
      expect(screen.queryByText(/booked and paid online/)).toBeTruthy();
    });

    it('says "per class" when every paid class has the same price', async () => {
      mockClassPrices = [500, 0, 500];
      await view();
      expect(screen.getByText(`${formatMoney(500, 'EUR', 'en')} per class`)).toBeTruthy();
      expect(screen.queryByText(/^from /)).toBeNull();
    });

    it('keeps the plain note when only free classes are scheduled', async () => {
      mockClassPrices = [0, 0];
      await view();
      expect(screen.getByTestId('pricing-single-class')).toBeTruthy();
      expect(screen.queryByText('Single class')).toBeNull();
      expect(screen.getByText(/booked and paid online/)).toBeTruthy();
    });
  });
});
