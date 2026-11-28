import { type Page, type Route } from '@playwright/test';

/**
 * Route mocks for the public API in its feature 002 shape (Localized text, levels, teacher
 * profiles, presentation). Classes are placed relative to "now" in the studio's time zone so
 * the home page and the current schedule week always have content. Tests override any path
 * with `overrides` (status + body, or a handler).
 */

export const TEACHER_ID = '00000000-0000-4000-8000-0000000000a1';
export const SECOND_TEACHER_ID = '00000000-0000-4000-8000-0000000000a2';
export const LEVELS = {
  beginner: {
    id: '6f1c2a52-0d0b-4b8e-9a51-2f0a3c1d0001',
    name: { fr: 'Débutant', en: 'Beginner' },
  },
  all: {
    id: '6f1c2a52-0d0b-4b8e-9a51-2f0a3c1d0002',
    name: { fr: 'Tous niveaux', en: 'All levels' },
  },
  intermediate: {
    id: '6f1c2a52-0d0b-4b8e-9a51-2f0a3c1d0003',
    name: { fr: 'Intermédiaire', en: 'Intermediate' },
  },
  advanced: { id: '6f1c2a52-0d0b-4b8e-9a51-2f0a3c1d0004', name: { fr: 'Avancé', en: 'Advanced' } },
} as const;

type Level = keyof typeof LEVELS;

/** An instant `days` from today at `hour:minute` Paris time (summer or winter offset). */
export function parisTime(days: number, hour: number, minute = 0): Date {
  const day = new Date(Date.now() + days * 86_400_000);
  const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(day);
  const utcGuess = new Date(
    `${ymd}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00Z`,
  );
  const parisHour = Number(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Paris',
      hour: '2-digit',
      hourCycle: 'h23',
    }).format(utcGuess),
  );
  return new Date(utcGuess.getTime() - (parisHour - hour) * 3_600_000);
}

export function mockClass(
  id: string,
  options: {
    title: string;
    titleEn?: string | null;
    at: Date;
    minutes?: number;
    level?: Level;
    teacher?: 'maya' | 'leo';
    capacity?: number;
    available?: number;
    priceMinor?: number;
    status?: 'scheduled' | 'cancelled';
  },
) {
  const capacity = options.capacity ?? 12;
  const available = options.available ?? capacity;
  const teacher = options.teacher ?? 'maya';
  return {
    id,
    title: { fr: options.title, en: options.titleEn ?? null },
    description: {
      fr: 'Une pratique guidée, pas à pas.',
      en: options.titleEn ? 'A guided practice, step by step.' : null,
    },
    level: LEVELS[options.level ?? 'all'],
    passEligible: true,
    teacherId: teacher === 'maya' ? TEACHER_ID : SECOND_TEACHER_ID,
    teacherName: teacher === 'maya' ? 'Maya Chen' : 'Léo Martin',
    startsAt: options.at.toISOString(),
    endsAt: new Date(options.at.getTime() + (options.minutes ?? 60) * 60_000).toISOString(),
    timezone: 'Europe/Paris',
    location: 'Salle Lumière',
    capacity,
    bookedCount: capacity - available,
    availableCount: available,
    priceMinor: options.priceMinor ?? 1500,
    status: options.status ?? 'scheduled',
    version: 1,
  };
}

export function defaultClasses() {
  return [
    mockClass('class-dawn', {
      title: 'Réveil en douceur',
      titleEn: 'Gentle wake-up',
      at: parisTime(1, 7, 30),
      level: 'beginner',
    }),
    mockClass('class-almost', {
      title: 'Vinyasa du soir',
      titleEn: 'Evening vinyasa',
      at: parisTime(1, 18, 30),
      level: 'intermediate',
      capacity: 10,
      available: 2,
    }),
    mockClass('class-full', {
      title: 'Yin & méditation',
      at: parisTime(2, 19),
      level: 'all',
      capacity: 8,
      available: 0,
      teacher: 'leo',
    }),
    mockClass('class-noon', {
      title: 'Pause déjeuner',
      titleEn: 'Lunch break flow',
      at: parisTime(2, 12, 15),
      minutes: 45,
      level: 'all',
      teacher: 'leo',
    }),
    mockClass('class-beginner-evening', {
      title: 'Yoga doux du soir',
      titleEn: 'Gentle evening yoga',
      at: parisTime(3, 19),
      level: 'beginner',
      available: 5,
    }),
    mockClass('class-advanced', {
      title: 'Postures avancées',
      at: parisTime(4, 17, 30),
      level: 'advanced',
    }),
  ];
}

export const PRESENTATION = {
  state: 'published',
  tagline: { fr: 'Un yoga doux et attentif', en: 'Gentle, attentive yoga' },
  introduction: {
    fr: '<p>Un petit studio de quartier.</p>',
    en: '<p>A small neighbourhood studio.</p>',
  },
  heroImage: null,
  practicalInfo: {
    address: '12 rue des Lilas, Paris',
    directions: { fr: 'Métro Place des Fêtes', en: 'Place des Fêtes metro' },
    phone: '+33 1 23 45 67 89',
    email: 'bonjour@iris.test',
    openingNotes: { fr: 'Accueil 15 minutes avant', en: null },
  },
  version: 1,
};

export const TEACHERS = [
  {
    teacherId: TEACHER_ID,
    displayName: 'Maya Chen',
    bio: { fr: 'Enseigne le vinyasa depuis dix ans.', en: 'Has taught vinyasa for ten years.' },
    photo: null,
  },
  {
    teacherId: SECOND_TEACHER_ID,
    displayName: 'Léo Martin',
    bio: { fr: 'Yin et méditation.', en: null },
    photo: null,
  },
];

const PAGE = {
  id: 'page-about',
  slug: 'about',
  title: { fr: 'À propos', en: 'About' },
  body: { fr: '<p>Notre studio vous accueille.</p>', en: '<p>Our studio welcomes you.</p>' },
  navigationLabel: { fr: 'À propos', en: 'About' },
  navigationPosition: 1,
  status: 'published',
  version: 1,
  publishedAt: '2026-01-01T10:00:00Z',
};

const NEWS = [
  {
    id: 'news-1',
    title: { fr: 'Nouveaux cours du soir', en: 'New evening classes' },
    body: { fr: '<p>Le vinyasa du soir arrive.</p>', en: '<p>Evening vinyasa is here.</p>' },
    status: 'published',
    authorId: TEACHER_ID,
    version: 1,
    publishedAt: '2026-10-01T10:00:00Z',
  },
  {
    id: 'news-2',
    title: { fr: 'Atelier respiration', en: null },
    body: { fr: '<p>Un atelier de 90 minutes.</p>', en: null },
    status: 'published',
    authorId: TEACHER_ID,
    version: 1,
    publishedAt: '2026-09-20T10:00:00Z',
  },
];

/** Published pass offers for the pricing page (feature 010 US8) and one draft the API never lists. */
export const PASS_OFFERS = [
  {
    id: 'offer-1',
    name: 'Carte 1 cours',
    sessionCount: 1,
    validityDays: 30,
    priceMinor: 2000,
    currency: 'EUR',
    status: 'published',
  },
  {
    id: 'offer-10',
    name: 'Carte 10 cours',
    sessionCount: 10,
    validityDays: 180,
    priceMinor: 15000,
    currency: 'EUR',
    status: 'published',
  },
  {
    id: 'offer-draft',
    name: 'Carte brouillon',
    sessionCount: 5,
    validityDays: 90,
    priceMinor: 9000,
    currency: 'EUR',
    status: 'draft',
  },
];

type Override =
  | { status: number; body: unknown }
  | ((route: Route, url: URL) => Promise<void> | void);

/**
 * A published appearance with English enabled, so the deployed secondary-language flag
 * (languages-off.spec.ts toggles it on the shared stack) cannot leak into a spec. Opt-in
 * (`mockCatalog(page, { englishEnabled: true })`): without it `/api/v1/appearance` answers 404 and
 * the theme-fallback specs see the app's own defaults.
 */
const ENGLISH_ENABLED_APPEARANCE = {
  studioName: 'Iris Yoga',
  secondaryLanguageEnabled: true,
  secondaryColor: null,
  colorIntensity: 'subtle',
  headerColor: 'neutral',
  footerColor: 'neutral',
  announcement: null,
  footer: null,
  isDefault: true,
  version: 0,
  tokens: {},
  menu: ['home', 'schedule', 'teachers', 'news', 'pricing'].map((id) => ({
    kind: 'route',
    id,
    visible: true,
    locked: false,
    label: null,
  })),
  homeSections: [
    'next_class',
    'upcoming_classes',
    'teachers',
    'pricing',
    'news',
    'practical_info',
  ].map((key) => ({ key, visible: true })),
  logo: null,
  hasIcon: false,
};

export async function mockCatalog(
  page: Page,
  {
    classes = defaultClasses(),
    overrides = {},
    englishEnabled = false,
  }: {
    classes?: ReturnType<typeof mockClass>[];
    overrides?: Record<string, Override>;
    englishEnabled?: boolean;
  } = {},
): Promise<void> {
  await page.route('**/api/v1/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const json = (status: number, body: unknown) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    const override = overrides[path];
    if (override) {
      if (typeof override === 'function') return override(route, url);
      return json(override.status, override.body);
    }
    if (path === '/api/v1/me') return json(401, { title: 'Unauthorized', status: 401 });
    if (path === '/api/v1/studio') {
      return json(200, {
        id: 'studio-id',
        name: 'Iris Yoga',
        description: '',
        timezone: 'Europe/Paris',
        currency: 'EUR',
        location: {},
      });
    }
    if (englishEnabled && path === '/api/v1/appearance') {
      return json(200, ENGLISH_ENABLED_APPEARANCE);
    }
    if (path === '/api/v1/presentation') return json(200, PRESENTATION);
    if (path === '/api/v1/teachers') return json(200, { items: TEACHERS });
    if (path === '/api/v1/class-levels') {
      return json(200, {
        items: Object.values(LEVELS).map((level, index) => ({
          ...level,
          position: index + 1,
          status: 'active',
        })),
      });
    }
    if (path === '/api/v1/pages') return json(200, { items: [PAGE], page: { nextCursor: null } });
    if (path === '/api/v1/pages/about') return json(200, PAGE);
    if (path.startsWith('/api/v1/pages/')) return json(404, { title: 'Not Found', status: 404 });
    if (path === '/api/v1/news') return json(200, { items: NEWS, page: { nextCursor: null } });
    if (path === '/api/v1/classes') {
      const from = url.searchParams.get('from');
      const to = url.searchParams.get('to');
      const limit = Number(url.searchParams.get('limit') ?? 25);
      const items = classes
        .filter((item) => item.status === 'scheduled')
        .filter(
          (item) =>
            (!from || item.startsAt >= new Date(from).toISOString()) &&
            (!to || item.startsAt < new Date(to).toISOString()),
        )
        .sort((a, b) => a.startsAt.localeCompare(b.startsAt))
        .slice(0, limit);
      return json(200, { items, page: { nextCursor: null } });
    }
    const classMatch = /^\/api\/v1\/classes\/([^/]+)$/.exec(path);
    if (classMatch) {
      const item = classes.find((c) => c.id === classMatch[1] && c.status === 'scheduled');
      return item ? json(200, item) : json(404, { title: 'Not Found', status: 404 });
    }
    if (path === '/api/v1/pass-offers') return json(200, { items: PASS_OFFERS });
    if (path === '/api/v1/agreement/current') return json(404, { title: 'Not Found', status: 404 });
    return json(404, { title: 'Not Found', status: 404 });
  });
}
