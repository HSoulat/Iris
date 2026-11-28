import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, render, screen } from '@testing-library/react-native';
import { useState } from 'react';
import { Pressable, Text } from 'react-native';

import { useCatalogResource } from '../../src/features/public-catalog/use-catalog-resource';

// Regression (feature 010): an inline loader must not restart the fetch on every render.
const mockListPassOffers = jest.fn<(signal?: AbortSignal) => Promise<unknown>>();
jest.mock('../../src/config/api-base-url', () => ({
  apiBaseUrl: () => 'http://api.test',
  MISSING_API_BASE_URL: 'missing',
}));
jest.mock('@iris/api-client', () => ({
  createPublicCatalogClient: () => ({
    listPassOffers: (signal?: AbortSignal) => mockListPassOffers(signal),
  }),
}));

let mockReload: () => void = () => undefined;
let mockSetDep: (value: number) => void = () => undefined;

function Probe() {
  const [dep, setDep] = useState(0);
  mockSetDep = setDep;
  // An inline loader: a new function identity on every render.
  const resource = useCatalogResource(
    (client, signal) =>
      (client as never as { listPassOffers: (s: AbortSignal) => Promise<unknown> }).listPassOffers(
        signal,
      ),
    [dep],
  );
  mockReload = resource.reload;
  return (
    <Pressable>
      <Text>{resource.status}</Text>
    </Pressable>
  );
}

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

describe('useCatalogResource', () => {
  beforeEach(() => {
    mockListPassOffers.mockReset();
    // Cap the calls so a refetch loop fails the test instead of hanging it.
    mockListPassOffers.mockImplementation(async () => {
      if (mockListPassOffers.mock.calls.length > 20) throw new Error('refetch loop');
      return { items: [] };
    });
  });

  it('fetches once with an inline loader and reaches success', async () => {
    await render(<Probe />);
    await settle();
    expect(screen.getByText('success')).toBeTruthy();
    expect(mockListPassOffers).toHaveBeenCalledTimes(1);
  });

  it('refetches on reload()', async () => {
    await render(<Probe />);
    await settle();
    await act(async () => mockReload());
    await settle();
    expect(mockListPassOffers).toHaveBeenCalledTimes(2);
  });

  it('refetches when a dependency changes', async () => {
    await render(<Probe />);
    await settle();
    await act(async () => mockSetDep(1));
    await settle();
    expect(mockListPassOffers).toHaveBeenCalledTimes(2);
  });
});
