/**
 * Home (FR-009, US1): hero with the studio photo, name, tagline, and "Find a class"; the next
 * classes; teachers; and the latest news. Each section has its own
 * loading, empty, and error state, so one failing service never blanks the page (FR-004).
 * Several failed sections share one banner with a single retry (T150), and failed studio
 * settings leave a neutral hero, never a permanent skeleton.
 * The "Full schedule" link ends the classes section. The page always has one h1 (a hidden one when
 * the hero has none).
 * The hero and introduction always come first; the sections, the next-class band among them
 * (`next_class`, FR-024a, T176), follow in the order and visibility the owner published (feature
 * 005, FR-025), or feature 002's order without one.
 */
import { Link, router } from 'expo-router';
import ArrowRight from 'lucide-react-native/icons/arrow-right';
import { Fragment, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useWindowDimensions, View } from 'react-native';
import {
  mediaUrl,
  studioLocalDate,
  type ClassSession,
  type HomeSectionKey,
  type Media,
  type NewsPost,
  type PublicCatalogClient,
} from '@iris/api-client';

import { apiBaseUrl } from '../../src/config/api-base-url';
import { homeClassCount, homeSectionOrder } from '../../src/features/appearance/home-sections';
import { useSession } from '../../src/features/auth/current-user';
import { returnToFor, safeReturnTo } from '../../src/features/auth/return-to';
import {
  useMyBookedClasses,
  type MyBookedClasses,
} from '../../src/features/bookings/my-booked-classes';
import { ClassRow } from '../../src/features/public-catalog/class-row';
import { HomePricing, useHomePricing } from '../../src/features/public-catalog/home-pricing';
import {
  contactHref,
  openExternal,
  showFooterContact,
} from '../../src/features/public-catalog/contact';
import { PageHead } from '../../src/features/public-catalog/page-head';
import { CARD_FOCUS } from '../../src/features/public-catalog/class-card';
import { RichText, htmlParagraphs } from '../../src/features/public-catalog/rich-text';
import { useStudioName } from '../../src/features/appearance/published-appearance';
import { homeSectionTone } from '../../src/features/public-catalog/home-section-tone';
import { Band, type BandTone } from '../../src/ui/band';
import { Skeleton } from '../../src/ui/skeleton';
import { LinkPressable } from '../../src/ui/link-pressable';
import { useDayMarker } from '../../src/features/public-catalog/day-marker';
import { usePublicStudio } from '../../src/features/public-catalog/studio-context';
import {
  TeacherSpotlight,
  useTeacherWeekCounts,
} from '../../src/features/public-catalog/teacher-spotlight';
import { usePublicPageLoading } from '../../src/features/public-catalog/page-loading';
import { useHasPublishedOffer } from '../../src/features/public-catalog/header-shortcuts';
import { useCatalogResource } from '../../src/features/public-catalog/use-catalog-resource';
import { formatDate } from '../../src/i18n/format';
import { resolveOwnerText, useContentLanguages } from '../../src/i18n/content-languages';
import { LocalizedText, useLocalized } from '../../src/i18n/localized-text';
import { useLanguage } from '../../src/preferences/language';
import { Button } from '../../src/ui/button';
import { Icon } from '../../src/ui/icon';
import { cn } from '../../src/ui/utils';
import { Pill } from '../../src/ui/pill';
import { Photo, photoSources } from '../../src/ui/photo';
import { ErrorState, LoadingSkeleton } from '../../src/ui/states';
import { Text } from '../../src/ui/text';

const LATEST_NEWS = 3;

type HomeEntry = { render: (tone: BandTone) => React.ReactNode };

export default function HomeScreen() {
  const { t } = useTranslation();
  const { presentation, appearance, loaded } = usePublicStudio();
  const tagline = useLocalized(presentation?.tagline ?? { fr: '', en: null });
  const heroTitle = useHeroTitle();
  const order = homeSectionOrder(appearance);
  // Offers are only fetched when the owner left the pricing section visible.
  const pricing = useHomePricing(order.includes('pricing'));
  const teachers = useHomeTeachers();
  // News is also read for the "no classes" empty state, which links to it only when there is some.
  const news = useHomeNews(order.includes('news') || order.includes('upcoming_classes'));
  const homeClasses = useHomeClasses(teachers);
  // The footer waits for every section that decides whether it appears (T156).
  usePublicPageLoading(
    homeClasses.classes.status === 'loading' ||
      teachers.resource.status === 'loading' ||
      (order.includes('news') && news.resource.status === 'loading') ||
      (order.includes('pricing') && pricing.state.status === 'loading'),
  );
  // Several failed sections share one banner and one retry (T150); a single failure keeps its
  // own error card in its section.
  const failed = [
    ...(order.includes('upcoming_classes') ? [homeClasses.classes] : []),
    ...(order.includes('teachers') ? [teachers.resource] : []),
    ...(order.includes('news') ? [news.resource] : []),
    ...(order.includes('pricing') ? [pricing.state] : []),
  ].filter((resource) => resource.status === 'error');
  const grouped = failed.length > 1;
  // Band tones follow the content (FR-022b). A section with nothing to show (no published offer, teacher or post, or its only class already in the next-class band) is
  // left out of the list. Errors and loading keep their section.
  // `practical_info` may still be in a published list; the footer shows that information now,
  // so it has no entry here and is skipped.
  const classItems =
    homeClasses.classes.status === 'success' ? homeClasses.classes.data.items : null;
  // The owner can hide the band; the list then starts at the first class (FR-024a, T176).
  const bandShown = order.includes('next_class');
  const sections: Partial<Record<HomeSectionKey, HomeEntry | null>> = {
    // The band keeps its own loading and empty states, so its entry is always there.
    next_class: { render: () => <NextClassBand resource={homeClasses} /> },
    upcoming_classes:
      bandShown && classItems && classItems.length === 1
        ? null
        : {
            render: (tone) => (
              <Section
                tone={tone}
                title={t('home.nextClasses')}
                action={{
                  label: t('home.fullSchedule'),
                  href: '/schedule',
                  testID: 'home-schedule-link-top',
                }}
              >
                <NextClasses
                  resource={homeClasses}
                  hasNews={news.hasNews}
                  grouped={grouped}
                  bandShown={bandShown}
                />
              </Section>
            ),
          },
    teachers: teachers.empty
      ? null
      : {
          render: (tone) => (
            <Section
              tone={tone}
              title={t('home.teachers')}
              action={{ label: t('home.allTeachers'), href: '/teachers' }}
            >
              <Teachers resource={teachers.resource} grouped={grouped} />
            </Section>
          ),
        },
    news: news.empty
      ? null
      : {
          render: (tone) => (
            <Section
              tone={tone}
              title={t('home.news')}
              action={{ label: t('home.allNews'), href: '/news' }}
            >
              <LatestNews resource={news.resource} grouped={grouped} />
            </Section>
          ),
        },
    pricing:
      pricing.shown.length > 0
        ? { render: (tone) => <HomePricing tone={tone} pricing={pricing} /> }
        : null,
  };
  const visible = order.filter((key) => sections[key]);
  return (
    // The shell reserves a viewport of height (CLS, SC-006). The loading hero and the loaded hero
    // are different nodes: the real one is inserted, nothing already painted moves.
    <View testID="home-root">
      <PageHead description={tagline.text || undefined} />
      {/* The page always has one h1: when the hero has none (settings failed, no studio name),
          a visually hidden one stands in. */}
      {loaded && !heroTitle ? (
        <Text variant="h1" className="sr-only">
          {t('nav.home')}
        </Text>
      ) : null}
      {loaded ? <Hero /> : <HeroLoading />}
      {/* Nothing below the hero until the studio data loaded: the introduction sits in the hero,
          and sections shown before it would shift when the hero grows (FR-081). A failed load
          still shows them. */}
      {loaded && grouped ? (
        <Band tone="section" testID="home-error-banner">
          <ErrorState
            onRetry={() => {
              for (const resource of failed) if ('reload' in resource) resource.reload();
            }}
          />
        </Band>
      ) : null}
      {loaded
        ? visible.map((key) => {
            const entry = sections[key]!;
            // FR-022b, design system bands: the tone follows the content, not the position.
            return (
              <Fragment key={key}>
                {entry.render(homeSectionTone(key, { noClasses: classItems?.length === 0 }))}
              </Fragment>
            );
          })
        : null}
    </View>
  );
}

/**
 * Home hero (FR-024, design system home hero), shaped by the screen and the photo in one surface band:
 * - from 768 px with a photo: a split, the text column beside the studio photo in a rounded 4:5
 *   box (text never over the photo);
 * - below 768 px with a photo (or while loading): stacked. The photo spans the full width with
 *   square corners in a fixed 4:3 box with nothing over it. Below it a rounded-top surface sheet
 *   (`hero-sheet`, pulled up 24 px over the photo's lower edge) holds the rule, h1, tagline and
 *   call to action in the normal text styles; the introduction follows on the same surface
 *   band. The skeleton fills the same 4:3 box, so nothing shifts when the data arrives;
 * - without a photo: one text column at every width and no placeholder panel.
 * The h1 is the owner's main title (FR-089a), else the studio name; while neither is known a
 * skeleton holds the place. While the studio data loads the photo box is reserved (a skeleton),
 * so nothing shifts when it arrives (FR-081). The photo keeps its high priority, as the page's
 * LCP element (SC-006).
 */
const WIDE_HERO = 768;

/**
 * The hero while the studio data loads: skeletons only (no button or text that would move when the
 * data arrives), in the stacked phone layout with its 4:3 photo box, or a text-column band from
 * 768 px. It is replaced, not updated, by `Hero` (CLS, SC-006).
 */
function HeroLoading() {
  const { width } = useWindowDimensions();
  const hidden = {
    'aria-hidden': true,
    accessibilityElementsHidden: true,
    importantForAccessibility: 'no-hide-descendants',
  } as const;
  const lines = (
    <>
      <Skeleton testID="studio-name-skeleton" className="h-10 w-48 max-w-full rounded" />
      <Skeleton testID="tagline-skeleton" className="h-7 w-64 max-w-full rounded" />
      <Skeleton className="h-12 w-40 max-w-full rounded" />
    </>
  );
  if (width >= WIDE_HERO) {
    return (
      <View testID="hero-loading" {...hidden}>
        <Band tone="surface" className="py-8 md:py-12">
          <View className="max-w-2xl gap-6">{lines}</View>
        </Band>
      </View>
    );
  }
  return (
    <View testID="hero-loading" className="bg-surface" {...hidden}>
      <View testID="hero-photo" className="bg-primary relative aspect-[4/3] w-full overflow-hidden">
        <Skeleton testID="hero-photo-skeleton" className="absolute inset-0 rounded-none" />
      </View>
      <View className="bg-surface relative -mt-6 gap-4 rounded-t-3xl px-4 pt-6 pb-6 md:px-8">
        {lines}
      </View>
    </View>
  );
}

/** The hero's h1 text: the owner's main title (FR-089a), else the studio name; '' when neither. */
function useHeroTitle(): string {
  const { studio, presentation } = usePublicStudio();
  const name = useStudioName(studio?.name);
  const language = useLanguage();
  const languages = useContentLanguages();
  // FR-089a/FR-093: English, else French, else the studio name. No default text, so an empty
  // English title falls back to French rather than to the studio name.
  return (
    resolveOwnerText(
      { fr: presentation?.homeTitle ?? '', en: presentation?.homeTitleEn },
      undefined,
      language,
      languages,
    ) ??
    name ??
    ''
  );
}

function Hero() {
  const { t } = useTranslation();
  const { width } = useWindowDimensions();
  const { presentation, loaded } = usePublicStudio();
  const title = useHeroTitle();
  const hero = presentation?.heroImage ?? null;
  const baseUrl = apiBaseUrl();
  const alt = useLocalized(hero?.altText ?? { fr: '', en: null });
  // The pricing link needs a published offer, whether or not the pricing section is shown.
  const hasOffer = useHasPublishedOffer() === true;
  const hasIntroduction = Boolean(
    presentation?.introduction.fr.trim() || presentation?.introduction.en?.trim(),
  );
  const hasPhoto = Boolean(hero && baseUrl);
  const wide = width >= WIDE_HERO;
  const stacked = !wide && (hasPhoto || !loaded);

  const photo = (
    <>
      {hero && baseUrl ? (
        <Photo
          sources={photoSources((w) => mediaUrl(baseUrl, hero.id, w))}
          alt={alt.text}
          aspectRatio={4 / 5}
          fill={stacked}
          priority="high"
          className="h-full rounded-none border-0"
        />
      ) : (
        // Reserves the photo box so it does not jump when the studio data arrives (CLS, T147).
        <Skeleton
          testID="hero-photo-skeleton"
          aria-hidden
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          className="absolute inset-0 rounded-none"
        />
      )}
    </>
  );

  const heading = title ? (
    <Text
      variant="h1"
      className="font-display text-ink border-b-0 pb-0 text-4xl break-words md:text-5xl lg:text-6xl"
    >
      {title}
    </Text>
  ) : // Loaded without any name (settings failed, no boot name): nothing, not a skeleton for ever.
  loaded ? null : (
    <Skeleton testID="studio-name-skeleton" className="h-10 w-48 max-w-full rounded" />
  );
  const tagline = !loaded ? (
    <Skeleton testID="tagline-skeleton" className="h-7 w-64 max-w-full rounded" />
  ) : presentation ? (
    <LocalizedText
      testID="hero-headline"
      value={presentation.tagline}
      className="text-muted max-w-xl text-lg"
    />
  ) : null;
  const introduction =
    loaded && presentation && hasIntroduction ? (
      <View testID="hero-introduction" className="max-w-xl">
        <RichText value={presentation.introduction} />
      </View>
    ) : null;
  const actions = (
    <View className="flex-row flex-wrap items-center gap-x-6 gap-y-2">
      <Button size="lg" className="max-w-full self-start" onPress={() => router.push('/schedule')}>
        <Text>{t('home.findClass')}</Text>
        <Icon as={ArrowRight} className="size-4" />
      </Button>
      {hasOffer ? (
        <Link href="/pricing" asChild>
          <LinkPressable
            testID="hero-pricing-link"
            accessibilityRole="link"
            className="min-h-11 justify-center"
          >
            <Text className="font-sans-semibold text-primary underline">{t('home.seePrices')}</Text>
          </LinkPressable>
        </Link>
      ) : null}
    </View>
  );
  const rule = <View testID="hero-rule" className="bg-secondary h-[3px] w-8 rounded-full" />;

  if (stacked) {
    return (
      <View testID="hero" className="bg-surface">
        <View
          testID="hero-photo"
          className="bg-primary relative aspect-[4/3] w-full overflow-hidden"
        >
          {photo}
        </View>
        <View
          testID="hero-sheet"
          className="bg-surface relative -mt-6 gap-4 rounded-t-3xl px-4 pt-6 pb-6 md:px-8"
        >
          {rule}
          {heading}
          {tagline}
          {actions}
        </View>
        {introduction ? (
          <Band tone="surface" className="pt-2 pb-8">
            {introduction}
          </Band>
        ) : null}
      </View>
    );
  }
  const text = (
    <View className="min-w-0 gap-6 md:flex-1 md:pt-8">
      {rule}
      {heading}
      {tagline}
      {introduction}
      {actions}
    </View>
  );
  return (
    <Band tone="surface" testID="hero" className="py-8 md:py-12">
      {wide && hasPhoto ? (
        <View testID="hero-split" className="flex-row items-start gap-12">
          {text}
          <View
            testID="hero-photo"
            className="bg-primary rounded-card relative aspect-[4/5] flex-1 overflow-hidden"
          >
            {photo}
          </View>
        </View>
      ) : (
        <View className="max-w-2xl">{text}</View>
      )}
    </Band>
  );
}

function Section({
  title,
  action,
  tone,
  children,
}: {
  tone: BandTone;
  title: string;
  action?: { label: string; href: '/schedule' | '/teachers' | '/news'; testID?: string };
  children: React.ReactNode;
}) {
  return (
    <Band tone={tone} testID="home-section">
      <View className="gap-6">
        <View className="flex-row flex-wrap items-end justify-between gap-2">
          <Text variant="h2" className="font-display border-b-0 pb-0 text-3xl md:text-4xl">
            {title}
          </Text>
          {action ? (
            <Link href={action.href} asChild>
              <LinkPressable
                accessibilityRole="link"
                accessibilityLabel={action.label}
                testID={action.testID}
                className="min-h-11 justify-center"
              >
                <Text className="text-primary font-sans-semibold">{action.label} →</Text>
              </LinkPressable>
            </Link>
          ) : null}
        </View>
        {children}
      </View>
    </Band>
  );
}

type ClassesResource = ReturnType<typeof useHomeClasses>;

/**
 * The upcoming classes for the next-class band and the owner's "Next classes" section (FR-024a):
 * one request for the owner's count plus one, so the band takes the first class and the section
 * lists the following `count`. Also the teacher photos for the rows (a failure only leaves
 * initials) and the booking action, which opens the schedule's pop-up on the class's studio-local
 * day, after sign-in when signed out.
 */
function useHomeClasses(teachers: ReturnType<typeof useHomeTeachers>) {
  const { timeZone, appearance } = usePublicStudio();
  const session = useSession();
  const count = homeClassCount(appearance);
  const load = useCallback(
    (client: PublicCatalogClient, signal: AbortSignal) =>
      client.getClasses({ limit: count + 1 }, signal),
    [count],
  );
  const classes = useCatalogResource(load, [count + 1]);
  const teacherList = teachers.resource;
  const photos = useMemo(() => {
    const byTeacher = new Map<string, Media | null>();
    if (teacherList.status === 'success')
      for (const p of teacherList.data.items) byTeacher.set(p.teacherId, p.photo);
    return byTeacher;
  }, [teacherList]);
  const book = (item: ClassSession) => {
    const day = studioLocalDate(new Date(item.startsAt), item.timezone ?? timeZone);
    const url = returnToFor('/schedule', { day, book: item.id });
    if (session.status === 'signed-in') router.push(url as never);
    else
      router.push({ pathname: '/sign-in', params: { returnTo: safeReturnTo(url, '/schedule') } });
  };
  const booked = useMyBookedClasses();
  return { classes, photos, book, count, booked };
}

/** The band shows the student's bookings (T137) when there are any; otherwise the first class. */
const showsBookings = (booked: MyBookedClasses) =>
  booked.status === 'ready' && booked.items.length > 0;

type NewsResource = ReturnType<typeof useHomeNews>['resource'];
type TeachersResource = ReturnType<typeof useHomeTeachers>['resource'];

/**
 * The teacher profiles, fetched once for the teachers section and the rows' photos. A failure
 * only leaves initials on the rows; the section itself shows its error. `empty` is an
 * empty successful load, which hides the section.
 */
function useHomeTeachers() {
  const load = useCallback(
    (client: PublicCatalogClient, signal: AbortSignal) => client.listTeacherProfiles(signal),
    [],
  );
  const resource = useCatalogResource(load, []);
  return { resource, empty: resource.status === 'success' && resource.data.items.length === 0 };
}

/** The latest news, fetched once for the news section and the empty state's "See news" action. */
function useHomeNews(enabled: boolean) {
  const load = useCallback(
    (client: PublicCatalogClient, signal: AbortSignal) =>
      enabled ? client.getNews(signal) : Promise.resolve({ items: [] as NewsPost[] }),
    [enabled],
  );
  const resource = useCatalogResource(load, [enabled]);
  const hasNews = resource.status === 'success' && resource.data.items.length > 0;
  return { resource, hasNews, empty: resource.status === 'success' && !hasNews };
}

/**
 * "Your next class" band (FR-024a): an owner home section (`next_class`, T176; first by
 * default, so right after the hero), with the first upcoming class as a class row (book action, ochre Today/Tomorrow pill when it
 * applies) and a link to the full schedule. Hidden while loading, on error, or with no class.
 */
function NextClassBand({ resource }: { resource: ClassesResource }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const { timeZone } = usePublicStudio();
  const marker = useDayMarker();
  const { classes, photos, book, booked } = resource;
  // A signed-in student's bookings are read first: show nothing until that settles.
  // A placeholder of about the band's height holds its place while the classes load, so the
  // sections below do not move when it fills in (CLS, SC-006).
  if (booked.status === 'loading' || classes.status === 'loading')
    return (
      <View
        testID="next-class-band-loading"
        aria-hidden
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <Band tone="surface">
          <View className="gap-4">
            <Skeleton className="h-11 w-56 max-w-full rounded" />
            <Skeleton className="h-24 w-full rounded" />
          </View>
        </Band>
      </View>
    );
  const mine = showsBookings(booked) ? booked.items : null;
  const first = mine ? mine[0] : classes.status === 'success' ? classes.data.items[0] : undefined;
  if (!first) return null;
  // The band lists its rows under day headings, the same as the "Prochains cours" section.
  const rows = mine ?? [first];
  const groups = groupByDay(rows, timeZone);
  return (
    <Band tone="surface" testID="next-class-band">
      <View className="gap-4">
        <Text variant="h2" className="font-display border-b-0 pb-0 text-2xl md:text-3xl">
          {t(mine && mine.length > 1 ? 'home.nextClassesBooked' : 'home.nextClass')}
        </Text>
        {groups.map((group) => (
          <View key={group.day} className="gap-2">
            <DayHeading
              group={group}
              marker={marker}
              timeZone={timeZone}
              language={language}
              pillTestID={
                group.items[0] === first
                  ? 'next-class-pill'
                  : `next-class-pill-${group.items[0]!.id}`
              }
              dateTestID="next-class-date"
            />
            {group.items.map((item) =>
              mine ? (
                <ClassRow key={item.id} item={item} photos={photos} onBook={book} booked />
              ) : (
                <ClassRow key={item.id} item={item} photos={photos} onBook={book} />
              ),
            )}
          </View>
        ))}
      </View>
    </Band>
  );
}

type DayGroup = { day: string; items: ClassSession[] };

/** Classes grouped by studio-local day, in order (the band and the "Prochains cours" list). */
function groupByDay(items: ClassSession[], timeZone: string): DayGroup[] {
  const result: DayGroup[] = [];
  for (const item of items) {
    const day = studioLocalDate(new Date(item.startsAt), item.timezone ?? timeZone);
    const last = result[result.length - 1];
    if (last && last.day === day) last.items.push(item);
    else result.push({ day, items: [item] });
  }
  return result;
}

/** A day heading above class rows: the Today/Tomorrow pill, else the muted date. */
function DayHeading({
  group,
  marker,
  timeZone,
  language,
  pillTestID,
  dateTestID,
}: {
  group: DayGroup;
  marker: ReturnType<typeof useDayMarker>;
  timeZone: string;
  language: ReturnType<typeof useLanguage>;
  pillTestID?: string;
  dateTestID?: string;
}) {
  const pill = marker(group.day);
  const first = group.items[0]!;
  return pill ? (
    <Pill className="self-start" testID={pillTestID}>
      {pill}
    </Pill>
  ) : (
    <Text
      numeric
      aria-hidden={dateTestID ? true : undefined}
      importantForAccessibility={dateTestID ? 'no' : undefined}
      testID={dateTestID}
      className="text-muted text-sm font-sans-semibold"
    >
      {formatDate(first.startsAt, language, first.timezone ?? timeZone)}
    </Text>
  );
}

function NextClasses({
  resource,
  hasNews,
  grouped,
  bandShown,
}: {
  resource: ClassesResource;
  hasNews: boolean;
  grouped: boolean;
  bandShown: boolean;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const { timeZone } = usePublicStudio();
  const marker = useDayMarker();
  const { classes, photos, book, count, booked } = resource;
  // The shown band holds the first class, so the list starts at the second; when the band shows
  // the student's bookings instead, or the owner hid it, the list starts at the first.
  const start = bandShown && !showsBookings(booked) ? 1 : 0;
  const rest = useMemo(
    () => (classes.status === 'success' ? classes.data.items.slice(start, start + count) : []),
    [classes, count, start],
  );
  const groups = useMemo(() => groupByDay(rest, timeZone), [rest, timeZone]);
  if (classes.status === 'loading' || booked.status === 'loading')
    return <LoadingSkeleton rows={count} rowHeight={96} shape="row" />;
  if (classes.status === 'error')
    return grouped ? null : <ErrorState error={classes.error} onRetry={classes.reload} />;
  if (classes.data.items.length === 0) return <NoClasses hasNews={hasNews} />;
  return (
    <View className="gap-4">
      {groups.map((group) => (
        <View key={group.day} className="gap-2" testID={`home-day-${group.day}`}>
          <DayHeading group={group} marker={marker} timeZone={timeZone} language={language} />
          {group.items.map((item) => (
            <ClassRow key={item.id} item={item} photos={photos} onBook={book} />
          ))}
        </View>
      ))}
      <Link href="/schedule" asChild>
        <LinkPressable
          testID="home-schedule-link"
          accessibilityRole="link"
          accessibilityLabel={t('home.fullSchedule')}
          className="min-h-11 justify-center self-start"
        >
          <Text className="text-primary font-sans-semibold">{t('home.fullSchedule')} →</Text>
        </LinkPressable>
      </Link>
    </View>
  );
}

function Teachers({
  resource: teachers,
  grouped,
}: {
  resource: TeachersResource;
  grouped: boolean;
}) {
  const counts = useTeacherWeekCounts();
  if (teachers.status === 'loading') return <LoadingSkeleton rows={2} rowHeight={96} shape="row" />;
  if (teachers.status === 'error')
    return grouped ? null : <ErrorState error={teachers.error} onRetry={teachers.reload} />;
  return (
    <TeacherSpotlight
      teachers={teachers.data.items}
      counts={counts.status === 'success' ? counts.data : undefined}
      mode="local"
    />
  );
}

function LatestNews({ resource: news, grouped }: { resource: NewsResource; grouped: boolean }) {
  if (news.status === 'loading') return <LoadingSkeleton rows={1} rowHeight={144} shape="row" />;
  if (news.status === 'error')
    return grouped ? null : <ErrorState error={news.error} onRetry={news.reload} />;
  return (
    <View className="gap-3 md:flex-row">
      {news.data.items.slice(0, LATEST_NEWS).map((post) => (
        <NewsCard key={post.id} post={post} />
      ))}
    </View>
  );
}

/**
 * "No classes at all" (FR-024b): flat text on the section tone, no card. The body mentions the
 * contact only when the link is shown, which needs the owner's email or phone and the footer's
 * `showContact` rule; "See the news" follows only when there is news.
 */
function NoClasses({ hasNews }: { hasNews: boolean }) {
  const { t } = useTranslation();
  const { presentation, appearance } = usePublicStudio();
  const href = showFooterContact(appearance) ? contactHref(presentation?.practicalInfo) : null;
  return (
    <View testID="home-no-classes" className="items-center gap-3 py-4">
      <Text variant="h4" className="text-center">
        {t('home.noClassesTitle')}
      </Text>
      <Text className="text-muted text-center">
        {href ? t('home.noClassesBodyContact') : t('home.noClassesBody')}
      </Text>
      <View className="flex-row flex-wrap items-center justify-center gap-3">
        {href ? (
          <Button
            testID="home-contact-link"
            role="link"
            accessibilityLabel={`${t('home.contactUs')}, ${t('common.opensExternally')}`}
            onPress={() => openExternal(href)}
          >
            <Text>{t('home.contactUs')}</Text>
          </Button>
        ) : null}
        {hasNews ? (
          <Button
            testID="home-see-news"
            variant={href ? 'outline' : 'default'}
            onPress={() => router.push('/news')}
          >
            <Text>{t('home.seeNews')}</Text>
          </Button>
        ) : null}
      </View>
    </View>
  );
}

/**
 * One home news card: a single link to the post on /news (FR-024b). The body is the post's plain
 * text in one `Text` with `numberOfLines`, which clamps at whole lines with an ellipsis on web
 * and native alike. `RichText` is a stack of blocks and cannot clamp (and its own links would
 * nest inside the card link), so the card shows the text without formatting; the news page
 * shows it in full.
 */
function NewsCard({ post }: { post: NewsPost }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const { timeZone } = usePublicStudio();
  const title = useLocalized(post.title).text;
  const body = htmlParagraphs(useLocalized(post.body).text).join(' ');
  const date = post.publishedAt ? formatDate(post.publishedAt, language, timeZone) : '';
  // The card's name carries what it shows: title, date and the start of the text.
  const excerpt = body.length > 140 ? `${body.slice(0, 140).trimEnd()}…` : body;
  return (
    <Link href={`/news#post-${post.id}`} asChild>
      <LinkPressable
        testID="home-news-card"
        accessibilityRole="link"
        accessibilityLabel={[title, date, excerpt].filter(Boolean).join(', ')}
        className={cn(
          'bg-card-highlight border-divider gap-2 rounded-card border p-4 md:flex-1',
          CARD_FOCUS,
        )}
      >
        {post.publishedAt ? (
          <Text numeric variant="muted">
            {formatDate(post.publishedAt, language, timeZone)}
          </Text>
        ) : null}
        <LocalizedText value={post.title} className="font-display text-xl" />
        <Text testID="home-news-body" numberOfLines={4} className="leading-7">
          {body}
        </Text>
        <Text className="text-primary font-sans-semibold">{t('home.readMore')}</Text>
      </LinkPressable>
    </Link>
  );
}
