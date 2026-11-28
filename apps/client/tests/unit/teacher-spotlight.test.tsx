import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react-native';
import type { TeacherProfile } from '@iris/api-client';

import { initI18n } from '../../src/i18n';
import { TeacherSpotlight } from '../../src/features/public-catalog/teacher-spotlight';

// Feature 010 US7 (T091): the spotlight in url and local selection modes.
const mockSetParams = jest.fn();
let mockParams: Record<string, string> = {};
let mockWide: boolean | undefined;

jest.mock('../../src/ui/page-header', () => {
  const actual = jest.requireActual('../../src/ui/page-header') as { useIsWide: () => boolean };
  return {
    ...actual,
    useIsWide: () => {
      const real = actual.useIsWide();
      return mockWide ?? real;
    },
  };
});

jest.mock('expo-router', () => ({
  router: { setParams: (p: unknown) => mockSetParams(p) },
  useLocalSearchParams: () => mockParams,
  Link: ({ children }: { children: React.ReactElement }) => children,
}));
jest.mock('../../src/config/api-base-url', () => ({ apiBaseUrl: () => 'https://api.test' }));
jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => ({ timeZone: 'Europe/Paris' }),
}));

const person = (teacherId: string, displayName: string): TeacherProfile => ({
  teacherId,
  displayName,
  bio: { fr: `Bio ${displayName}`, en: null },
  photo: null,
});
const teachers = [person('t1', 'Maya Chen'), person('t2', 'Léo Martin')];

describe('TeacherSpotlight', () => {
  beforeEach(async () => {
    mockParams = {};
    mockWide = undefined;
    mockSetParams.mockClear();
    await initI18n('en');
  });

  it('url mode: features the URL teacher and writes the param on press', async () => {
    mockParams = { teacher: 't2' };
    await render(<TeacherSpotlight teachers={teachers} counts={{ t2: 3 }} mode="url" />);
    expect(screen.getByTestId('teacher-showcase').props['aria-label']).toBe('Léo Martin');
    expect(screen.getByText('3 classes this week')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('teacher-card-t1'));
    expect(mockSetParams).toHaveBeenCalledWith({ teacher: 't1' });
  });

  it('local mode: selection changes the showcase without touching the router', async () => {
    mockParams = { teacher: 't2' }; // ignored in local mode
    await render(<TeacherSpotlight teachers={teachers} counts={undefined} mode="local" />);
    expect(screen.getByTestId('teacher-showcase').props['aria-label']).toBe('Maya Chen');
    expect(screen.getByTestId('teacher-card-t1').props['aria-pressed']).toBe(true);
    await fireEvent.press(screen.getByTestId('teacher-card-t2'));
    expect(screen.getByTestId('teacher-showcase').props['aria-label']).toBe('Léo Martin');
    expect(screen.getByTestId('teacher-card-t2').props['aria-pressed']).toBe(true);
    expect(screen.getByTestId('teacher-card-t1').props['aria-pressed']).toBe(false);
    expect(mockSetParams).not.toHaveBeenCalled();
  });

  it('a single teacher shows only the showcase, with no portrait strip (T140)', async () => {
    await render(<TeacherSpotlight teachers={[teachers[0]!]} counts={undefined} mode="local" />);
    expect(screen.getByTestId('teacher-showcase').props['aria-label']).toBe('Maya Chen');
    expect(screen.queryByTestId('teacher-card-t1')).toBeNull();
    expect(screen.queryByRole('group', { name: 'Teachers' })).toBeNull();
    expect(JSON.stringify(screen.toJSON())).not.toContain('teacher-card-');
  });

  it('renders the portrait strip before the showcase, with no visible selected text', async () => {
    await render(<TeacherSpotlight teachers={teachers} counts={undefined} mode="local" />);
    const tree = JSON.stringify(screen.toJSON());
    expect(tree.indexOf('teacher-card-t1')).toBeGreaterThan(-1);
    expect(tree.indexOf('teacher-card-t1')).toBeLessThan(tree.indexOf('teacher-showcase'));
    expect(screen.queryByText('Selected')).toBeNull();
    expect(screen.queryByText('Sélectionné')).toBeNull();
    expect(screen.getByTestId('teacher-card-t1').props['aria-pressed']).toBe(true);
    expect(screen.getByTestId('teacher-card-t2').props['aria-pressed']).toBe(false);
    expect(screen.getByTestId('teacher-card-t1').props.accessibilityLabel).toBe('Maya Chen');
  });

  it('dims only the avatar of an unselected teacher, never the name (contrast)', async () => {
    await render(<TeacherSpotlight teachers={teachers} counts={undefined} mode="local" />);
    const card = screen.getByTestId('teacher-card-t2');
    expect(String(card.props.className ?? '')).not.toContain('opacity');
    const avatar = card.children.find(
      (c) => typeof c !== 'string' && c.props['aria-hidden'] === true,
    );
    expect(avatar).toBeDefined();
    const cls = String(typeof avatar === 'string' ? '' : avatar?.props.className);
    expect(cls).toContain('opacity-70');
    expect(cls).toContain('group-hover:opacity-100');
    const selected = screen.getByTestId('teacher-card-t1');
    expect(String(selected.props.className ?? '')).not.toContain('opacity');
  });

  it('hints that the phone strip scrolls with a decorative edge fade (T169)', async () => {
    mockWide = false;
    await render(<TeacherSpotlight teachers={teachers} counts={{}} mode="local" />);
    const fade = screen.getByTestId('teacher-strip-fade', { includeHiddenElements: true });
    expect(fade.props['aria-hidden']).toBe(true);
    expect(fade.props.pointerEvents).toBe('none');
  });
});
