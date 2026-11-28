import { afterEach, beforeAll, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

// Feature 011 (T043, US5, FR-026/FR-029): the "Maps" section of the privacy page.
jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
const mockOpenExternal = jest.fn<(url: string) => void>();
jest.mock('../../src/features/public-catalog/contact', () => ({
  openExternal: (url: string) => mockOpenExternal(url),
}));

import PrivacyScreen from '../../app/(public)/legal/privacy';
import { initI18n } from '../../src/i18n';
import {
  getMapsConsent,
  grantMapsConsent,
  withdrawMapsConsent,
} from '../../src/preferences/maps-consent';

beforeAll(async () => {
  await initI18n('en');
});
afterEach(() => {
  withdrawMapsConsent();
  mockOpenExternal.mockReset();
});

describe('privacy page Maps section', () => {
  it('explains the IP disclosure, links to the OSMF policy and shows the choice', async () => {
    await render(<PrivacyScreen />);
    expect(screen.getByText('Maps')).toBeTruthy();
    expect(screen.getByText(/receives your IP address and browser details/)).toBeTruthy();
    expect(screen.getByText('Maps ask before loading.')).toBeTruthy();
    await fireEvent.press(screen.getByText('OpenStreetMap Foundation privacy policy'));
    expect(mockOpenExternal).toHaveBeenCalledWith('https://osmfoundation.org/wiki/Privacy_Policy');
  });

  it('disables the stop button until consent is granted, then withdraws it', async () => {
    await render(<PrivacyScreen />);
    const stop = () => screen.getByRole('button', { name: 'Stop loading maps automatically' });
    expect(stop().props.accessibilityState?.disabled ?? stop().props['aria-disabled']).toBeTruthy();
    await act(async () => grantMapsConsent());
    expect(screen.getByText('Maps load automatically on this device.')).toBeTruthy();
    await fireEvent.press(stop());
    expect(getMapsConsent()).toBe(false);
    expect(screen.getByText('Maps ask before loading.')).toBeTruthy();
  });
});
