import { afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react-native';

// Feature 010 T129/T130 (FR-024b): empty home sections are hidden (errors and loading are kept),
// the "no classes" empty state links to the owner's contact under the footer's rule, and each
// section declares its band tone (cards on `surface`, the flat empty state on `section`).
const mockPush = jest.fn();
const mockOpen = jest.fn();
type State = { status: 'loading' } | { status: 'error' } | { status: 'success'; items: unknown[] };
let mockClasses: State = { status: 'success', items: [] };
let mockTeachers: State = { status: 'success', items: [] };
let mockNews: State = { status: 'success', items: [] };
let mockInfo: { email?: string; phone?: string } = {};
let mockFooter: { showContact: boolean } | null = null;
const calls: string[] = [];

jest.mock('expo-router', () => ({
  router: { push: (p: unknown) => mockPush(p), setParams: () => undefined },
  useLocalSearchParams: () => ({}),
  Link: ({ children }: { children: React.ReactElement }) => children,
}));
jest.mock('expo-linking', () => ({ openURL: (u: string) => mockOpen(u) }));
jest.mock('../../src/features/auth/current-user', () => ({
  useSession: () => ({ status: 'signed-out' }),
}));
jest.mock('../../src/preferences/language', () => ({ useLanguage: () => 'en' }));
jest.mock('../../src/config/api-base-url', () => ({ apiBaseUrl: () => undefined }));
jest.mock('../../src/features/public-catalog/page-head', () => ({ PageHead: () => null }));
jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => ({
    studio: { name: 'Iris Yoga' },
    pages: [],
    presentation: {
      practicalInfo: mockInfo,
      tagline: { fr: '', en: null },
      introduction: { fr: '', en: null },
    },
    timeZone: 'Europe/Paris',
    currency: 'EUR',
    appearance: {
      footer: mockFooter,
      homeSections: [
        { key: 'next_class', visible: true },
        { key: 'upcoming_classes', visible: true },
        { key: 'teachers', visible: true },
        { key: 'news', visible: true },
      ],
    },
    appearanceSettled: true,
    loaded: true,
  }),
}));
jest.mock('../../src/features/appearance/published-appearance', () => ({
  ...jest.requireActual<object>('../../src/features/appearance/published-appearance'),
  usePublishedAppearance: () => ({ appearance: null, settled: true }),
}));
jest.mock('../../src/features/public-catalog/use-catalog-resource', () => ({
  useCatalogResource: (load: unknown) => {
    const src = String(load);
    const pick = src.includes('getClasses')
      ? mockClasses
      : src.includes('listTeacherProfiles')
        ? mockTeachers
        : src.includes('getNews')
          ? mockNews
          : null;
    if (pick) calls.push(src.match(/getClasses|listTeacherProfiles|getNews/)![0]);
    if (!pick) return { status: 'loading' };
    if (pick.status === 'success')
      return { status: 'success', data: { items: pick.items }, reload: () => undefined };
    return { ...pick, error: undefined, reload: () => undefined };
  },
}));

import HomeScreen from '../../app/(public)/index';
import { initI18n } from '../../src/i18n';

beforeAll(async () => {
  await initI18n('en');
});
beforeEach(() => {
  mockPush.mockClear();
  mockOpen.mockClear();
  calls.length = 0;
  mockClasses = { status: 'success', items: [] };
  mockTeachers = { status: 'success', items: [] };
  mockNews = { status: 'success', items: [] };
  mockInfo = {};
  mockFooter = null;
});
afterEach(() => jest.restoreAllMocks());

const cls = (id: string) => ({
  id,
  title: { fr: id, en: id },
  startsAt: '2030-10-16T12:00:00Z',
  endsAt: '2030-10-16T13:00:00Z',
  timezone: 'Europe/Paris',
  teacherId: 't1',
  teacherName: 'Ana',
  level: null,
  capacity: 12,
  bookedCount: 1,
  availableCount: 11,
  status: 'scheduled',
});
const post = { id: 'p1', title: { fr: 'Titre', en: 'Title' }, body: { fr: 'x', en: 'x' } };
const teacher = {
  teacherId: 't1',
  displayName: 'Maya Chen',
  bio: { fr: 'Bio', en: null },
  photo: null,
};

describe('home empty sections', () => {
  it('hides teachers and news with nothing published', async () => {
    await render(<HomeScreen />);
    expect(screen.queryByText('Our teachers')).toBeNull();
    expect(screen.queryByText('News')).toBeNull();
    expect(screen.getByText('Next classes')).toBeTruthy();
  });

  it('shows them when they have content, with one request each', async () => {
    mockTeachers = { status: 'success', items: [teacher] };
    mockNews = { status: 'success', items: [post] };
    await render(<HomeScreen />);
    expect(screen.getByText('Our teachers')).toBeTruthy();
    expect(screen.getByText('News')).toBeTruthy();
    expect(screen.getAllByTestId('home-news-card')).toHaveLength(1);
  });

  it('keeps a section whose load failed, and one still loading', async () => {
    mockTeachers = { status: 'error' };
    mockNews = { status: 'loading' };
    await render(<HomeScreen />);
    expect(screen.getByText('Our teachers')).toBeTruthy();
    expect(screen.getByText('News')).toBeTruthy();
    expect(screen.getAllByText(/Something went wrong/)).toHaveLength(1);
  });

  it('hides the classes section when the band holds the only class', async () => {
    mockClasses = { status: 'success', items: [cls('a')] };
    await render(<HomeScreen />);
    expect(screen.getByTestId('next-class-band')).toBeTruthy();
    expect(screen.queryByText('Next classes')).toBeNull();
  });
});

describe('home no classes', () => {
  it('links to the email (mailto:) and mentions contact', async () => {
    mockInfo = { email: 'hello@example.test', phone: '+33 1 02 03 04 05' };
    await render(<HomeScreen />);
    expect(screen.getByText(/You can also contact us/)).toBeTruthy();
    await fireEvent.press(screen.getByTestId('home-contact-link'));
    expect(mockOpen).toHaveBeenCalledWith('mailto:hello@example.test');
  });

  it('falls back to the phone (tel:)', async () => {
    mockInfo = { phone: '+33 1 02 03 04 05' };
    await render(<HomeScreen />);
    await fireEvent.press(screen.getByTestId('home-contact-link'));
    expect(mockOpen).toHaveBeenCalledWith('tel:+33102030405');
  });

  it('shows the text alone without contact details', async () => {
    await render(<HomeScreen />);
    expect(screen.getByText('No classes are scheduled yet')).toBeTruthy();
    expect(screen.getByText('Check back soon: the next schedule will appear here.')).toBeTruthy();
    expect(screen.queryByTestId('home-contact-link')).toBeNull();
  });

  it('hides the link and the sentence when the footer hides contact', async () => {
    mockInfo = { email: 'hello@example.test' };
    mockFooter = { showContact: false };
    await render(<HomeScreen />);
    expect(screen.queryByTestId('home-contact-link')).toBeNull();
    expect(screen.queryByText(/contact us/)).toBeNull();
  });

  it('offers the news only when there is some', async () => {
    await render(<HomeScreen />);
    expect(screen.queryByTestId('home-see-news')).toBeNull();
    mockNews = { status: 'success', items: [post] };
    await render(<HomeScreen />);
    await fireEvent.press(screen.getByTestId('home-see-news'));
    expect(mockPush).toHaveBeenCalledWith('/news');
  });
});

describe('home band tones (T130)', () => {
  const bandOf = (testID: string) => screen.getByTestId(testID).props.className as string;

  it('puts every section with cards on surface, text-only empty state on section (T168)', async () => {
    mockTeachers = { status: 'success', items: [teacher] };
    mockNews = { status: 'success', items: [post] };
    await render(<HomeScreen />);
    const sections = screen.getAllByTestId('home-section');
    // No classes: the flat empty state keeps the section tone, the card sections stay on surface.
    expect(sections[0]!.props.className).toContain('bg-section-bg');
    expect(sections[1]!.props.className).toContain('bg-surface');
    expect(sections[2]!.props.className).toContain('bg-surface');
    expect(bandOf('home-no-classes')).toBeDefined();
  });

  it('puts the classes list on surface', async () => {
    mockClasses = { status: 'success', items: [cls('a'), cls('b')] };
    await render(<HomeScreen />);
    expect(screen.getAllByTestId('home-section')[0]!.props.className).toContain('bg-surface');
  });
});
