import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { renderHook, waitFor } from '@testing-library/react-native';

// Feature 015 (T003): one published-offer check shared by the hero and the header.
let mockResult: { status: string; data?: { items: { status: string }[] } } = {
  status: 'loading',
};
let mockLoader: ((client: unknown, signal: AbortSignal) => Promise<unknown>) | null = null;
jest.mock('../../src/features/public-catalog/use-catalog-resource', () => ({
  useCatalogResource: (load: typeof mockLoader) => {
    mockLoader = load;
    return mockResult;
  },
}));

import { useHasPublishedOffer } from '../../src/features/public-catalog/header-shortcuts';

const offers = (...statuses: string[]) => ({
  status: 'success',
  data: { items: statuses.map((status) => ({ status })) },
});

describe('useHasPublishedOffer', () => {
  beforeEach(() => {
    mockResult = { status: 'loading' };
    mockLoader = null;
  });

  it('is unknown while the offers load', async () => {
    const { result } = await renderHook(() => useHasPublishedOffer());
    expect(result.current).toBe('unknown');
  });

  it('is true when at least one offer is published', async () => {
    mockResult = offers('draft', 'published');
    const { result } = await renderHook(() => useHasPublishedOffer());
    expect(result.current).toBe(true);
  });

  it('is false when no offer is published', async () => {
    mockResult = offers('draft', 'archived');
    const { result } = await renderHook(() => useHasPublishedOffer());
    expect(result.current).toBe(false);
  });

  it('is false when the list is empty', async () => {
    mockResult = offers();
    const { result } = await renderHook(() => useHasPublishedOffer());
    expect(result.current).toBe(false);
  });

  it('is false when the call fails', async () => {
    mockResult = { status: 'error' };
    const { result } = await renderHook(() => useHasPublishedOffer());
    expect(result.current).toBe(false);
  });

  it('loads through listPassOffers', async () => {
    await renderHook(() => useHasPublishedOffer());
    const listPassOffers = jest.fn(async () => ({ items: [] }));
    const signal = new AbortController().signal;
    await mockLoader?.({ listPassOffers }, signal);
    await waitFor(() => expect(listPassOffers).toHaveBeenCalledWith(signal));
  });
});
