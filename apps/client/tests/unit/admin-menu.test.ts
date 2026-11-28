import {
  ADMIN_SECTIONS,
  groupedSections,
  isRouteAllowed,
  sectionForPath,
  visibleSections,
} from '../../src/features/admin/menu';

// ui-contract § Admin area: one menu definition drives the menu, the guards, and these tests.
describe('admin menu (FR-022, FR-023, SC-004)', () => {
  it('shows the owner all twelve sections in order', () => {
    expect(visibleSections('owner').map((s) => s.id)).toEqual([
      'overview',
      'schedule',
      'rosters',
      'bookings',
      'content',
      'appearance',
      'offers',
      'finance',
      'team',
      'security',
      'settings',
      'account',
    ]);
  });

  it('shows a professor only their teaching tools, with offers read-only', () => {
    const sections = visibleSections('professor');
    expect(sections.map((s) => s.id)).toEqual([
      'overview',
      'schedule',
      'rosters',
      'content',
      'offers',
      'teacher-profile',
      'account',
    ]);
    expect(sections.find((s) => s.id === 'offers')?.professorScope).toBe('read-only');
  });

  it('reaches every section in at most two selections: open the menu, pick the section', () => {
    for (const section of ADMIN_SECTIONS) {
      expect(sectionForPath(section.route)?.id).toBe(section.id);
      // The menu lists every visible section directly (no nesting), so one selection after
      // opening the menu reaches it; sub-pages are one more link inside the section.
      expect(section.route.split('/').filter(Boolean).length).toBeLessThanOrEqual(2);
    }
  });

  it('maps sub-pages to their section and guards owner-only sub-pages', () => {
    expect(sectionForPath('/admin/schedule/levels')?.id).toBe('schedule');
    expect(sectionForPath('/admin/rosters/abc/attendance')?.id).toBe('rosters');
    expect(sectionForPath('/admin')?.id).toBe('overview');
    expect(isRouteAllowed('/admin/schedule/levels', 'professor')).toBe(false);
    expect(isRouteAllowed('/admin/schedule/levels', 'owner')).toBe(true);
    expect(isRouteAllowed('/admin/finance', 'professor')).toBe(false);
    expect(isRouteAllowed('/admin/settings/agreement', 'professor')).toBe(false);
    expect(isRouteAllowed('/admin/schedule/abc', 'professor')).toBe(true);
    // T113: the look editor is owner-only, the own teacher profile professor-only.
    expect(isRouteAllowed('/admin/appearance', 'owner')).toBe(true);
    expect(isRouteAllowed('/admin/appearance', 'professor')).toBe(false);
    expect(isRouteAllowed('/admin/profile', 'professor')).toBe(true);
    expect(isRouteAllowed('/admin/profile', 'owner')).toBe(false);
    expect(isRouteAllowed('/admin/content', 'professor')).toBe(true);
  });

  // FR-036: groups hold neighbouring sections in 002's order; the single list stays the source.
  it('assigns each section to a group, neighbours together, in the 002 order', () => {
    expect(ADMIN_SECTIONS.map((s) => [s.id, s.group])).toEqual([
      ['overview', 'teaching'],
      ['schedule', 'teaching'],
      ['rosters', 'teaching'],
      ['bookings', 'teaching'],
      ['content', 'site'],
      ['appearance', 'site'],
      ['offers', 'business'],
      ['finance', 'business'],
      ['team', 'administration'],
      ['teacher-profile', 'administration'],
      ['security', 'administration'],
      ['settings', 'administration'],
      ['account', 'administration'],
    ]);
  });

  it('groups the owner menu into four headed groups', () => {
    const groups = groupedSections('owner');
    expect(groups.map((g) => g.group)).toEqual(['teaching', 'site', 'business', 'administration']);
    expect(groups.map((g) => g.label)).toEqual([
      'admin.menu.group.teaching',
      'admin.menu.group.site',
      'admin.menu.group.business',
      'admin.menu.group.administration',
    ]);
    expect(groups.flatMap((g) => g.sections.map((s) => s.id))).toEqual(
      visibleSections('owner').map((s) => s.id),
    );
  });

  it('hides groups with no visible section for a professor', () => {
    const groups = groupedSections('professor');
    expect(groups.map((g) => g.group)).toEqual(['teaching', 'site', 'business', 'administration']);
    expect(groups.map((g) => g.sections.map((s) => s.id))).toEqual([
      ['overview', 'schedule', 'rosters'],
      ['content'],
      ['offers'],
      ['teacher-profile', 'account'],
    ]);
  });
});
