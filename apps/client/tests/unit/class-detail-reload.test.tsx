import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { render } from '@testing-library/react-native';

// T132: the class detail loader reads `classId`, so a new id must change the hook dependencies.
let mockParams: Record<string, string> = {};
let mockDeps: unknown[][] = [];

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), replace: jest.fn() },
  useLocalSearchParams: () => mockParams,
  Link: ({ children }: { children: React.ReactElement }) => children,
}));
jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => ({ timeZone: 'Europe/Paris' }),
}));
jest.mock('../../src/features/auth/current-user', () => ({
  useSession: () => ({ status: 'signed-out' }),
}));
jest.mock('../../src/features/notifications/use-live-updates', () => ({
  useLiveUpdates: () => undefined,
}));
jest.mock('../../src/features/public-catalog/use-catalog-resource', () => ({
  useCatalogResource: (_load: unknown, deps: unknown[]) => {
    mockDeps.push(deps);
    return { status: 'loading', reload: () => undefined };
  },
}));

import ClassDetailScreen from '../../app/(public)/classes/[classId]';
import { initI18n } from '../../src/i18n';

const same = (a: unknown[], b: unknown[]) =>
  a.length === b.length && a.every((v, i) => Object.is(v, b[i]));

describe('ClassDetailScreen loading', () => {
  beforeEach(async () => {
    mockDeps = [];
    await initI18n('en');
  });

  it('reloads for a new classId, and not on an unrelated re-render', async () => {
    mockParams = { classId: 'c1' };
    const view = await render(<ClassDetailScreen />);
    await view.rerender(<ClassDetailScreen />);
    expect(same(mockDeps[0]!, mockDeps[1]!)).toBe(true);
    mockParams = { classId: 'c2' };
    await view.rerender(<ClassDetailScreen />);
    expect(same(mockDeps[1]!, mockDeps[2]!)).toBe(false);
  });
});
