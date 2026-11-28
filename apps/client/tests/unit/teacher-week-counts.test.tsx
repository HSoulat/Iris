import { describe, expect, it, jest } from '@jest/globals';
import { renderHook } from '@testing-library/react-native';

// T132: the counts loader reads the studio time zone, so a zone change must change the
// dependencies of the resource hook.
let mockZone = 'Europe/Paris';
const mockDeps: unknown[][] = [];

jest.mock('expo-router', () => ({
  router: { setParams: jest.fn() },
  useLocalSearchParams: () => ({}),
  Link: ({ children }: { children: React.ReactElement }) => children,
}));
jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => ({ timeZone: mockZone }),
}));
jest.mock('../../src/features/public-catalog/use-catalog-resource', () => ({
  useCatalogResource: (_load: unknown, deps: unknown[]) => {
    mockDeps.push(deps);
    return { status: 'loading', reload: () => undefined };
  },
}));

import { useTeacherWeekCounts } from '../../src/features/public-catalog/teacher-spotlight';

const same = (a: unknown[], b: unknown[]) =>
  a.length === b.length && a.every((v, i) => Object.is(v, b[i]));

describe('useTeacherWeekCounts', () => {
  it('refetches when the studio time zone changes, and not otherwise', async () => {
    const view = await renderHook(() => useTeacherWeekCounts());
    await view.rerender({});
    expect(same(mockDeps[0]!, mockDeps[1]!)).toBe(true);
    mockZone = 'America/New_York';
    await view.rerender({});
    expect(same(mockDeps[1]!, mockDeps[2]!)).toBe(false);
  });
});
