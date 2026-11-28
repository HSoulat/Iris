import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { renderHook } from '@testing-library/react-native';
import { act } from 'react';

const mockStartCheckout = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockPush = jest.fn();
const mockOpenURL = jest.fn<(url: string) => Promise<void>>();

jest.mock('@iris/api-client', () => ({ newIdempotencyKey: () => 'key-1' }));
jest.mock('../../src/features/bookings/api', () => ({
  studentClient: () => ({ startCheckout: mockStartCheckout }),
}));
jest.mock('expo-router', () => ({ router: { push: (p: unknown) => mockPush(p) } }));
jest.mock('expo-linking', () => ({
  createURL: (path: string) => `iris://${path}`,
  openURL: (url: string) => mockOpenURL(url),
}));

import { usePassPurchase } from '../../src/features/commerce/use-pass-purchase';

describe('usePassPurchase', () => {
  beforeEach(() => {
    mockStartCheckout.mockReset();
    mockOpenURL.mockReset();
    mockPush.mockReset();
  });

  it('starts a session-pass checkout and opens the provider page', async () => {
    mockStartCheckout.mockResolvedValue({ providerRedirectUrl: 'https://pay.test/x' });
    const { result } = await renderHook(() => usePassPurchase());
    await act(async () => {
      await result.current.buy('offer-1');
    });
    expect(mockStartCheckout).toHaveBeenCalledWith(
      { purchaseType: 'session_pass', purchaseReference: 'offer-1', returnUrl: 'iris:///passes' },
      'key-1',
    );
    expect(mockOpenURL).toHaveBeenCalledWith('https://pay.test/x');
    expect(result.current.failed).toBe(false);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('completes a free order without a redirect and opens the passes page', async () => {
    mockStartCheckout.mockResolvedValue({ status: 'confirmed', providerRedirectUrl: null });
    const { result } = await renderHook(() => usePassPurchase('/pricing'));
    await act(async () => {
      await result.current.buy('offer-1');
    });
    expect(mockOpenURL).not.toHaveBeenCalled();
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/passes', params: { paid: '1' } });
    expect(result.current.failed).toBe(false);
  });

  it('uses a custom return path', async () => {
    mockStartCheckout.mockResolvedValue({});
    const { result } = await renderHook(() => usePassPurchase('/pricing'));
    await act(async () => {
      await result.current.buy('offer-1');
    });
    expect(mockStartCheckout.mock.calls[0]?.[0]).toMatchObject({ returnUrl: 'iris:///pricing' });
    expect(mockOpenURL).not.toHaveBeenCalled();
  });

  it('flags a failure', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    mockStartCheckout.mockRejectedValue(new Error('boom'));
    const { result } = await renderHook(() => usePassPurchase());
    await act(async () => {
      await result.current.buy('offer-1');
    });
    expect(result.current.failed).toBe(true);
  });
});
