import { NAV_ICONS } from '../../src/ui/nav-icons';

// The ui-contract "Navigation icons" table: destination key -> lucide icon module.
const CONTRACT: Record<string, string> = {
  home: 'house',
  schedule: 'calendar-days',
  teachers: 'users-round',
  news: 'newspaper',
  // 010 ui-contract: the public pricing page.
  pricing: 'tag',
  page: 'file',
  'external-link': 'external-link',
  'my-bookings': 'ticket',
  waitlist: 'hourglass',
  passes: 'wallet-cards',
  // 010 ui-contract: "My pass" menu item.
  'my-pass': 'ticket-check',
  notifications: 'bell',
  account: 'user-round',
  profile: 'id-card',
  'sign-in': 'log-in',
  'sign-out': 'log-out',
  overview: 'layout-dashboard',
  rosters: 'list-checks',
  bookings: 'clipboard-list',
  content: 'file-text',
  appearance: 'palette',
  'teacher-profile': 'user-pen',
  offers: 'badge-percent',
  finance: 'landmark',
  team: 'users',
  security: 'shield-check',
  settings: 'settings',
  admin: 'briefcase',
  about: 'info',
  'source-code': 'code',
  instagram: 'camera',
  facebook: 'thumbs-up',
  youtube: 'circle-play',
  tiktok: 'music',
  linkedin: 'briefcase-business',
  whatsapp: 'message-circle',
};

describe('NAV_ICONS', () => {
  it('has an icon for every key of the contract table, and no other key', () => {
    expect(Object.keys(NAV_ICONS).sort()).toEqual(Object.keys(CONTRACT).sort());
  });

  it('uses no icon component for two keys (FR-066)', () => {
    const icons = Object.values(NAV_ICONS);
    expect(new Set(icons).size).toBe(icons.length);
  });

  it.each(Object.entries(CONTRACT))('maps %s to lucide-react-native %s', (key, file) => {
    const lucide = require(`lucide-react-native/icons/${file}`).default;
    expect(lucide).toBeDefined();
    expect(NAV_ICONS[key as keyof typeof NAV_ICONS]).toBe(lucide);
  });
});
