import { afterEach, beforeAll, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { PortalHost } from '@rn-primitives/portal';

// Feature 014, T021: "Confirm it's you" replaces the test-session re-verification.
const mockNavigate = jest.fn();
jest.mock('../../src/features/auth/navigate', () => ({
  navigateToStart: (url: string) => mockNavigate(url),
  currentPath: () => '/admin/team?tab=a',
}));
jest.mock('../../src/config/api-base-url', () => ({ apiBaseUrl: () => 'https://iris.test' }));

import {
  notifyReverificationRequired,
  onReverificationRequired,
} from '../../src/features/auth/reverify-gate';
import { ReverifyDialogHost } from '../../src/features/auth/reverify-dialog';
import { initI18n } from '../../src/i18n';

beforeAll(async () => {
  await initI18n('en');
});
afterEach(() => jest.clearAllMocks());

async function host() {
  await render(
    <>
      <ReverifyDialogHost />
      <PortalHost />
    </>,
  );
}

describe('re-verification dialog', () => {
  it('opens on a recent-MFA refusal and Continue goes to the reauthenticate route', async () => {
    await host();
    const response = new Response(JSON.stringify({ code: 'auth.recent_mfa_required' }), {
      status: 403,
    });
    const wrapped = onReverificationRequired((async () => response) as unknown as typeof fetch);
    await act(async () => {
      const result = await wrapped('https://iris.test/x');
      expect(result.status).toBe(403);
    });
    expect(screen.getByText("Confirm it's you")).toBeTruthy();
    expect(screen.getByText(/not saved will be lost/)).toBeTruthy();
    await fireEvent.press(screen.getByText('Continue'));
    expect(mockNavigate).toHaveBeenCalledWith(
      'https://iris.test/api/v1/auth/sign-in?mode=reauthenticate&returnTo=%2Fadmin%2Fteam%3Ftab%3Da',
    );
  });

  it('Cancel closes it without navigating', async () => {
    await host();
    await act(async () => notifyReverificationRequired());
    await fireEvent.press(screen.getByText('Cancel'));
    expect(screen.queryByText("Confirm it's you")).toBeNull();
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('ignores other refusals', async () => {
    await host();
    const other = new Response(JSON.stringify({ code: 'forbidden' }), { status: 403 });
    await act(async () => {
      await onReverificationRequired((async () => other) as unknown as typeof fetch)(
        'https://iris.test/x',
      );
    });
    expect(screen.queryByText("Confirm it's you")).toBeNull();
  });
});
