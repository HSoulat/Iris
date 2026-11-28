import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { render, screen } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import type { TeacherProfile } from '@iris/api-client';

import { TeacherShowcase } from '../../src/features/public-catalog/teacher-showcase';
import { initI18n } from '../../src/i18n';

// Feature 010 US7 (T050): the featured teacher of the teachers page. FR-039, FR-041, FR-042.
jest.mock('expo-router', () => {
  const { cloneElement } = jest.requireActual<typeof import('react')>('react');
  return {
    Link: ({
      href,
      children,
    }: {
      href: { pathname: string; params: Record<string, string> };
      children: React.ReactElement<object>;
    }) =>
      cloneElement(children, {
        accessibilityHint: `${href.pathname}?teacher=${href.params.teacher}`,
      }),
  };
});
let mockWide = false;
jest.mock('../../src/ui/page-header', () => ({
  ...jest.requireActual<object>('../../src/ui/page-header'),
  useIsWide: () => mockWide,
}));
jest.mock('../../src/config/api-base-url', () => ({ apiBaseUrl: () => 'https://api.test' }));

const MAYA: TeacherProfile = {
  teacherId: 't1',
  displayName: 'Maya Chen',
  bio: { fr: 'Prof de hatha.', en: 'Hatha teacher.' },
  photo: { id: 'm1', altText: { fr: 'Maya au studio', en: null }, width: 1600, height: 2000 },
};
const LEO: TeacherProfile = {
  teacherId: 't2',
  displayName: 'Léo Martin',
  bio: { fr: 'Vinyasa.', en: null },
  photo: null,
};

describe('TeacherShowcase', () => {
  afterEach(() => {
    mockWide = false;
  });

  it('crops the photo 4:3 below 768 px, toward the top, and 3:4 when wide (FR-041a)', async () => {
    await initI18n('fr');
    const { rerender } = await render(<TeacherShowcase teacher={MAYA} classesThisWeek={1} />);
    const image = screen.getByLabelText('Maya au studio');
    expect(StyleSheet.flatten(image.props.style).aspectRatio).toBeCloseTo(4 / 3);
    expect(image.props.contentPosition).toEqual({ top: 0, left: '50%' });
    await rerender(<TeacherShowcase teacher={LEO} classesThisWeek={1} />);
    expect(
      StyleSheet.flatten(screen.getByTestId('teacher-showcase-initials').props.style).aspectRatio,
    ).toBeCloseTo(4 / 3);
    mockWide = true;
    await rerender(<TeacherShowcase teacher={MAYA} classesThisWeek={2} />);
    expect(
      StyleSheet.flatten(screen.getByLabelText('Maya au studio').props.style).aspectRatio,
    ).toBeCloseTo(3 / 4);
  });

  it('is a region named by the teacher, with the full bio', async () => {
    await initI18n('en');
    await render(<TeacherShowcase teacher={MAYA} classesThisWeek={3} />);
    const region = screen.getByTestId('teacher-showcase');
    expect(region.props.role).toBe('region');
    expect(region.props['aria-label']).toBe('Maya Chen');
    expect(screen.getByText('Hatha teacher.')).toBeTruthy();
  });

  it('uses the published alt text, and the name when there is none', async () => {
    await initI18n('fr');
    const { rerender } = await render(<TeacherShowcase teacher={MAYA} classesThisWeek={1} />);
    expect(screen.getByLabelText('Maya au studio')).toBeTruthy();
    await rerender(
      <TeacherShowcase
        teacher={{ ...MAYA, photo: { ...MAYA.photo!, altText: { fr: '', en: null } } }}
        classesThisWeek={1}
      />,
    );
    expect(screen.getAllByLabelText('Maya Chen').length).toBeGreaterThan(0);
  });

  it('shows a large initials panel without a photo', async () => {
    await initI18n('fr');
    await render(<TeacherShowcase teacher={LEO} classesThisWeek={1} />);
    expect(screen.getByTestId('teacher-showcase-initials')).toBeTruthy();
    expect(screen.getByText('LM')).toBeTruthy();
  });

  it('words the count, including zero', async () => {
    await initI18n('en');
    const { rerender } = await render(<TeacherShowcase teacher={LEO} classesThisWeek={1} />);
    expect(screen.getByText('1 class this week')).toBeTruthy();
    await rerender(<TeacherShowcase teacher={LEO} classesThisWeek={4} />);
    expect(screen.getByText('4 classes this week')).toBeTruthy();
    await rerender(<TeacherShowcase teacher={LEO} classesThisWeek={0} />);
    expect(screen.getByText('0 classes this week')).toBeTruthy();
  });

  it('links View sessions to the schedule filtered on the teacher', async () => {
    await initI18n('en');
    await render(<TeacherShowcase teacher={MAYA} classesThisWeek={2} />);
    const link = screen.getByTestId('teacher-showcase-sessions');
    expect(String(link.props.className).split(/\s+/)).toContain('min-h-11');
    expect(link.props.accessibilityHint).toBe('/schedule?teacher=t1');
    expect(screen.getByText(/View sessions/)).toBeTruthy();
  });

  it('announces the change of teacher politely', async () => {
    await initI18n('en');
    const { rerender } = await render(<TeacherShowcase teacher={MAYA} classesThisWeek={2} />);
    const live = screen.getByTestId('teacher-showcase-live');
    expect(live.props['aria-live']).toBe('polite');
    expect(live.props.accessibilityLiveRegion).toBe('polite');
    expect(screen.getByText('Showing Maya Chen')).toBeTruthy();
    await rerender(<TeacherShowcase teacher={LEO} classesThisWeek={0} />);
    expect(screen.getByText('Showing Léo Martin')).toBeTruthy();
  });

  it('marks the teacher name as a level 3 heading and hides the arrow of the link (T165)', async () => {
    await initI18n('en');
    await render(<TeacherShowcase teacher={MAYA} classesThisWeek={2} />);
    const heading = screen.getByRole('heading', { name: 'Maya Chen' });
    expect(heading.props['aria-level']).toBe(3);
    expect(screen.getByTestId('teacher-showcase-sessions').props.accessibilityLabel).toBe(
      'View sessions',
    );
  });

  it('keeps the wide text column to its content, centred beside the photo (T168)', async () => {
    mockWide = true;
    await render(<TeacherShowcase teacher={MAYA} classesThisWeek={2} />);
    const text = String(screen.getByTestId('teacher-showcase-text').props.className).split(/\s+/);
    expect(text).toEqual(expect.arrayContaining(['self-center', 'max-w-xl']));
    const root = String(screen.getByTestId('teacher-showcase').props.className).split(/\s+/);
    expect(root).toContain('justify-center');
  });
});
