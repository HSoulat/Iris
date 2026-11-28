/**
 * Navigation icons (ui-contract § Navigation icons, FR-066, FR-067): one map from destination
 * key to a Lucide icon, shared by the menus, the public header and the footer social links.
 * Lucide 1.x ships no brand icons, so each social network gets its own generic icon; social
 * links always show the network name next to it.
 */
import { Icon } from './icon';
import BadgePercent from 'lucide-react-native/icons/badge-percent';
import Bell from 'lucide-react-native/icons/bell';
import Briefcase from 'lucide-react-native/icons/briefcase';
import BriefcaseBusiness from 'lucide-react-native/icons/briefcase-business';
import CalendarDays from 'lucide-react-native/icons/calendar-days';
import Camera from 'lucide-react-native/icons/camera';
import CirclePlay from 'lucide-react-native/icons/circle-play';
import ClipboardList from 'lucide-react-native/icons/clipboard-list';
import Code from 'lucide-react-native/icons/code';
import ExternalLink from 'lucide-react-native/icons/external-link';
import File from 'lucide-react-native/icons/file';
import FileText from 'lucide-react-native/icons/file-text';
import Hourglass from 'lucide-react-native/icons/hourglass';
import IdCard from 'lucide-react-native/icons/id-card';
import House from 'lucide-react-native/icons/house';
import Info from 'lucide-react-native/icons/info';
import Landmark from 'lucide-react-native/icons/landmark';
import LayoutDashboard from 'lucide-react-native/icons/layout-dashboard';
import ListChecks from 'lucide-react-native/icons/list-checks';
import LogIn from 'lucide-react-native/icons/log-in';
import LogOut from 'lucide-react-native/icons/log-out';
import MessageCircle from 'lucide-react-native/icons/message-circle';
import Music from 'lucide-react-native/icons/music';
import Newspaper from 'lucide-react-native/icons/newspaper';
import Palette from 'lucide-react-native/icons/palette';
import Settings from 'lucide-react-native/icons/settings';
import ShieldCheck from 'lucide-react-native/icons/shield-check';
import Tag from 'lucide-react-native/icons/tag';
import ThumbsUp from 'lucide-react-native/icons/thumbs-up';
import TicketCheck from 'lucide-react-native/icons/ticket-check';
import Ticket from 'lucide-react-native/icons/ticket';
import UserPen from 'lucide-react-native/icons/user-pen';
import UserRound from 'lucide-react-native/icons/user-round';
import Users from 'lucide-react-native/icons/users';
import UsersRound from 'lucide-react-native/icons/users-round';
import WalletCards from 'lucide-react-native/icons/wallet-cards';
import { createElement } from 'react';

export const NAV_ICONS = {
  home: House,
  schedule: CalendarDays,
  teachers: UsersRound,
  news: Newspaper,
  page: File,
  'external-link': ExternalLink,
  'my-bookings': Ticket,
  waitlist: Hourglass,
  passes: WalletCards,
  pricing: Tag,
  'my-pass': TicketCheck,
  notifications: Bell,
  account: UserRound,
  profile: IdCard,
  'sign-in': LogIn,
  'sign-out': LogOut,
  overview: LayoutDashboard,
  rosters: ListChecks,
  bookings: ClipboardList,
  content: FileText,
  appearance: Palette,
  'teacher-profile': UserPen,
  offers: BadgePercent,
  finance: Landmark,
  team: Users,
  security: ShieldCheck,
  settings: Settings,
  admin: Briefcase,
  about: Info,
  'source-code': Code,
  instagram: Camera,
  facebook: ThumbsUp,
  youtube: CirclePlay,
  tiktok: Music,
  linkedin: BriefcaseBusiness,
  whatsapp: MessageCircle,
} as const;

export type NavIconName = keyof typeof NAV_ICONS;

/** `menu` is size-5 (20 px), `dense` is size-4 (16 px); the stroke stays at Lucide's 2. */
export type NavIconSize = 'menu' | 'dense';

export interface NavIconProps {
  name: NavIconName;
  /** Visible label next to the icon: the icon is then decorative and hidden from assistive tech. */
  label?: string;
  /** Accessible name when no label is shown (FR-067); pass the translated destination name. */
  accessibleName?: string;
  size?: NavIconSize;
  /** Extra classes, for example a text colour; the icon follows the colour of its label. */
  className?: string;
}

export function NavIcon({ name, label, accessibleName, size = 'menu', className }: NavIconProps) {
  const sizeClass = size === 'dense' ? 'size-4' : 'size-5';
  const common = {
    as: NAV_ICONS[name],
    className: className ? `${sizeClass} ${className}` : sizeClass,
    strokeWidth: 2,
  };
  if (label) {
    return createElement(Icon, { ...common, 'aria-hidden': true });
  }
  return createElement(Icon, { ...common, role: 'img', 'aria-label': accessibleName ?? name });
}
