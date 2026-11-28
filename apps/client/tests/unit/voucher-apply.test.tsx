import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

const mockClient = {
  validateVoucher: jest.fn<(...a: unknown[]) => Promise<unknown>>(),
  startCheckout: jest.fn<(...a: unknown[]) => Promise<unknown>>(),
};
const mockReplace = jest.fn();
const mockOpenURL = jest.fn<(url: string) => Promise<void>>();
let mockParams: Record<string, string> = {};

jest.mock('@iris/api-client', () => ({ newIdempotencyKey: () => 'key-1' }));
jest.mock('expo-router', () => ({
  router: { replace: (p: unknown) => mockReplace(p) },
  useLocalSearchParams: () => mockParams,
}));
jest.mock('expo-linking', () => ({
  createURL: (path: string) => `iris://${path}`,
  openURL: (url: string) => mockOpenURL(url),
}));
jest.mock('../../src/features/bookings/api', () => ({ studentClient: () => mockClient }));
jest.mock('../../src/preferences/language', () => ({ useLanguage: () => 'en' }));
jest.mock('../../src/features/public-catalog/page-head', () => ({ PageHead: () => null }));

import ApplyVoucherScreen from '../../app/(student)/vouchers/apply';
import { initI18n } from '../../src/i18n';

const quote = (total: number) => ({
  accepted: true,
  rejectionReason: null,
  originalAmountMinor: 1500,
  discountAmountMinor: 1500 - total,
  totalAmountMinor: total,
  currency: 'EUR',
});

async function startCheckout(total: number) {
  mockClient.validateVoucher.mockResolvedValue(quote(total));
  await render(<ApplyVoucherScreen />);
  await fireEvent.changeText(screen.getByLabelText('Voucher code'), 'FREE');
  await fireEvent.press(screen.getByText('Check'));
  await screen.findByText(/^Total:/);
}

describe('voucher screen', () => {
  beforeEach(async () => {
    await initI18n('en');
    jest.clearAllMocks();
    mockParams = { purchaseType: 'session_pass', purchaseReference: 'offer-1' };
  });

  it('reads a zero total as free and completes without a redirect', async () => {
    await startCheckout(0);
    expect(screen.getByText('Total: Free')).toBeTruthy();
    mockClient.startCheckout.mockResolvedValue({ status: 'confirmed', providerRedirectUrl: null });
    await fireEvent.press(screen.getByText('Confirm'));
    await waitFor(() =>
      expect(mockReplace).toHaveBeenCalledWith({ pathname: '/passes', params: { paid: '1' } }),
    );
    expect(mockOpenURL).not.toHaveBeenCalled();
  });

  it('opens the booking after a free class booking', async () => {
    mockParams = { purchaseType: 'class_booking', purchaseReference: 'b1' };
    await startCheckout(0);
    mockClient.startCheckout.mockResolvedValue({ status: 'confirmed', providerRedirectUrl: null });
    await fireEvent.press(screen.getByText('Confirm'));
    await waitFor(() =>
      expect(mockReplace).toHaveBeenCalledWith({
        pathname: '/bookings/[bookingId]',
        params: { bookingId: 'b1' },
      }),
    );
  });

  it('still redirects to the provider for a paid total', async () => {
    await startCheckout(1200);
    mockClient.startCheckout.mockResolvedValue({
      status: 'pending',
      providerRedirectUrl: 'https://pay.test/x',
    });
    await fireEvent.press(screen.getByText('Pay with this voucher'));
    await waitFor(() => expect(mockOpenURL).toHaveBeenCalledWith('https://pay.test/x'));
    expect(mockReplace).not.toHaveBeenCalled();
  });
});
