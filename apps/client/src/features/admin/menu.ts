/**
 * The admin area's single menu definition (ui-contract § Admin area). The sidebar, the
 * collapsed phone menu, the section guard, and the unit tests all read this list, so menu
 * visibility and access rules cannot drift apart. The server's RBAC stays authoritative;
 * hiding a section only avoids offering what the server would refuse (FR-022, FR-023).
 */
import type { NavIconName } from '../../ui/nav-icons';

export type AdminRole = 'owner' | 'professor';

export type AdminSectionId =
  | 'overview'
  | 'schedule'
  | 'rosters'
  | 'bookings'
  | 'content'
  | 'appearance'
  | 'offers'
  | 'finance'
  | 'team'
  | 'teacher-profile'
  | 'security'
  | 'settings'
  | 'account';

/** Menu groups (FR-036; T113): "site" is the public site (content and look). */
export type AdminGroupId = 'teaching' | 'site' | 'business' | 'administration';

export const ADMIN_GROUPS: readonly AdminGroupId[] = [
  'teaching',
  'site',
  'business',
  'administration',
];

export interface AdminSection {
  id: AdminSectionId;
  group: AdminGroupId;
  /** i18n key of the menu label. */
  label: string;
  /** Key of the destination's icon in `NAV_ICONS` (FR-066). */
  icon: NavIconName;
  route: string;
  roles: readonly AdminRole[];
  /** How a professor sees the section, when it differs from the owner's view. */
  professorScope?: 'own' | 'read-only';
}

export const ADMIN_SECTIONS: readonly AdminSection[] = [
  {
    id: 'overview',
    group: 'teaching',
    label: 'admin.menu.overview',
    icon: 'overview',
    route: '/admin',
    roles: ['owner', 'professor'],
    professorScope: 'own',
  },
  {
    id: 'schedule',
    group: 'teaching',
    label: 'admin.menu.schedule',
    icon: 'schedule',
    route: '/admin/schedule',
    roles: ['owner', 'professor'],
    professorScope: 'own',
  },
  {
    id: 'rosters',
    group: 'teaching',
    label: 'admin.menu.rosters',
    icon: 'rosters',
    route: '/admin/rosters',
    roles: ['owner', 'professor'],
    professorScope: 'own',
  },
  {
    id: 'bookings',
    group: 'teaching',
    label: 'admin.menu.bookings',
    icon: 'bookings',
    route: '/admin/bookings',
    roles: ['owner'],
  },
  {
    id: 'content',
    group: 'site',
    label: 'admin.menu.content',
    icon: 'content',
    route: '/admin/content',
    roles: ['owner', 'professor'],
    professorScope: 'own',
  },
  {
    id: 'appearance',
    group: 'site',
    label: 'admin.menu.appearance',
    icon: 'appearance',
    route: '/admin/appearance',
    roles: ['owner'],
  },
  {
    id: 'offers',
    group: 'business',
    label: 'admin.menu.offers',
    icon: 'offers',
    route: '/admin/offers',
    roles: ['owner', 'professor'],
    professorScope: 'read-only',
  },
  {
    id: 'finance',
    group: 'business',
    label: 'admin.menu.finance',
    icon: 'finance',
    route: '/admin/finance',
    roles: ['owner'],
  },
  {
    id: 'team',
    group: 'administration',
    label: 'admin.menu.team',
    icon: 'team',
    route: '/admin/team',
    roles: ['owner'],
  },
  {
    id: 'teacher-profile',
    group: 'administration',
    label: 'admin.menu.teacherProfile',
    icon: 'teacher-profile',
    route: '/admin/profile',
    roles: ['professor'],
    professorScope: 'own',
  },
  {
    id: 'security',
    group: 'administration',
    label: 'admin.menu.security',
    icon: 'security',
    route: '/admin/security',
    roles: ['owner'],
  },
  {
    id: 'settings',
    group: 'administration',
    label: 'admin.menu.settings',
    icon: 'settings',
    route: '/admin/settings',
    roles: ['owner'],
  },
  {
    id: 'account',
    group: 'administration',
    label: 'admin.menu.account',
    icon: 'account',
    route: '/admin/account',
    roles: ['owner', 'professor'],
  },
];

/** Sub-pages reserved for the owner inside sections a professor may otherwise open. */
const OWNER_ONLY_SUBPAGES = ['/admin/schedule/levels', '/admin/content/media'];

export function visibleSections(role: AdminRole): AdminSection[] {
  return ADMIN_SECTIONS.filter((section) => section.roles.includes(role));
}

export interface AdminSectionGroup {
  group: AdminGroupId;
  /** i18n key of the group heading. */
  label: string;
  sections: AdminSection[];
}

/** The role's visible sections split into groups, in menu order; empty groups are left out. */
export function groupedSections(role: AdminRole): AdminSectionGroup[] {
  const visible = visibleSections(role);
  return ADMIN_GROUPS.map((group) => ({
    group,
    label: `admin.menu.group.${group}`,
    sections: visible.filter((section) => section.group === group),
  })).filter((entry) => entry.sections.length > 0);
}

/** The section a path belongs to: the longest matching route prefix. */
export function sectionForPath(pathname: string): AdminSection | undefined {
  const path = pathname.replace(/\/+$/, '') || '/';
  return [...ADMIN_SECTIONS]
    .sort((a, b) => b.route.length - a.route.length)
    .find((section) => path === section.route || path.startsWith(`${section.route}/`));
}

export function isRouteAllowed(pathname: string, role: AdminRole): boolean {
  if (
    role === 'professor' &&
    OWNER_ONLY_SUBPAGES.some((p) => pathname === p || pathname.startsWith(`${p}/`))
  ) {
    return false;
  }
  const section = sectionForPath(pathname);
  return section !== undefined && section.roles.includes(role);
}

/** The admin role of a signed-in person, owner first; null when they have neither. */
export function adminRoleOf(roles: readonly string[]): AdminRole | null {
  if (roles.includes('owner')) return 'owner';
  if (roles.includes('professor')) return 'professor';
  return null;
}
