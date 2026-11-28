import type { LocalizedText } from './localized';
import type { Presentation, TeacherProfile } from './presentation';
import type { PassOffer } from './student';

export interface Studio {
  id: string;
  name: string;
  description: string;
  timezone: string;
  currency: string;
  location?: Record<string, unknown>;
  /** Feature 007. Absent means true (English on). */
  secondaryLanguageEnabled?: boolean;
}

export interface ContentPage {
  id: string;
  slug: string;
  title: LocalizedText;
  /** Sanitized rich text. */
  body: LocalizedText;
  navigationLabel?: LocalizedText;
  navigationPosition?: number;
  status: 'draft' | 'published' | 'archived';
  version: number;
  publishedAt: string | null;
}

export interface NewsPost {
  id: string;
  title: LocalizedText;
  body: LocalizedText;
  status: 'draft' | 'published' | 'archived';
  authorId: string;
  publishedAt: string | null;
  version: number;
}

export interface ClassLevelRef {
  id: string;
  name: LocalizedText;
}

export interface ClassLevel extends ClassLevelRef {
  position: number;
  status: 'active' | 'retired';
}

export interface ClassSession {
  id: string;
  title: LocalizedText;
  description?: LocalizedText;
  /** Null only for records created before levels existed. */
  level?: ClassLevelRef | null;
  passEligible?: boolean;
  teacherId: string;
  teacherName: string;
  startsAt: string;
  endsAt: string;
  timezone?: string;
  location?: string | null;
  capacity: number;
  bookedCount: number;
  availableCount: number;
  priceMinor?: number;
  status: 'scheduled' | 'cancelled' | 'completed' | 'archived';
  version: number;
}

export type TimeOfDay = 'morning' | 'afternoon' | 'evening';

/** Schedule query (FR-011, FR-012); `from`/`to` are instants, the time filter is studio-local. */
export interface ClassQuery {
  from?: string;
  to?: string;
  teacher?: string;
  level?: string;
  time?: TimeOfDay;
  limit?: number;
  cursor?: string;
}

export interface Page<T> {
  items: T[];
  page: { nextCursor: string | null };
}

/** One affected date of a series problem (feature 004). */
export interface ProblemItem {
  position?: number;
  startsAt?: string;
  code?: string;
}

/** The planning members of a problem+json body (feature 004, research §8). */
export interface ProblemDetails {
  /** Stable, translatable code such as `class.start_in_past`. */
  code?: string;
  /** The form field the problem belongs to, such as `startsAt`. */
  field?: string;
  items?: ProblemItem[];
  /** Partial refund refusals (feature 002, FR-066): what is still refundable, in minor units. */
  remainingMinor?: number;
  /** Feature 007, only with `location_in_use`. */
  classCount?: number;
  seriesCount?: number;
  /** Feature 007, only with `media_in_use`. */
  usageCount?: number;
  /** Feature 007, only with a 412 on a content or appearance save. */
  changedAt?: string;
  changedBy?: ProblemChangedBy;
  /** Feature 007, only with `appearance.contrast_failed`: nearest compliant shade per colour. */
  suggestions?: ColorSuggestions;
  /** Feature 011, only with `profile.version_conflict`: the stored profile (parsed by profile.ts). */
  current?: unknown;
}

/** Nearest compliant `#rrggbb` shade of each entered colour whose checks fail (feature 007). */
export interface ColorSuggestions {
  main?: string;
  accent?: string;
  /** Only when the owner entered a secondary colour. */
  secondary?: string;
}

/** Who last changed a resource a stale save collided with; `displayName` is null if unresolved. */
export interface ProblemChangedBy {
  userId?: string;
  displayName: string | null;
}

/** Feature 007 problem codes (`ApiError.code`); the client translates each one. */
export const FEATURE_007_PROBLEM_CODES = [
  'attendance_window_closed',
  'attendance_not_started',
  'attendance_class_not_markable',
  'attendance_clear_owner_only',
  'attendance_booking_not_in_class',
  'attendance_version_conflict',
  'location_in_use',
  'voucher_code_taken',
  'voucher_percentage_too_high',
  'voucher_dates_invalid',
  'voucher_currency_mismatch',
  'media_not_allowed',
  'media_in_use',
  'link_scheme_not_allowed',
  'label_too_long',
  'locked_entry',
  'too_many_items',
  'announcement_dates_invalid',
  'content_version_conflict',
] as const;
export type Feature007ProblemCode = (typeof FEATURE_007_PROBLEM_CODES)[number];

export class ApiError extends Error {
  readonly code?: string;
  readonly field?: string;
  readonly items?: ProblemItem[];
  readonly remainingMinor?: number;
  readonly classCount?: number;
  readonly seriesCount?: number;
  readonly usageCount?: number;
  readonly changedAt?: string;
  readonly changedBy?: ProblemChangedBy;
  readonly suggestions?: ColorSuggestions;
  readonly current?: unknown;

  constructor(
    message: string,
    public readonly status: number,
    details: ProblemDetails = {},
  ) {
    super(message);
    this.name = 'ApiError';
    this.code = details.code;
    this.field = details.field;
    this.items = details.items;
    this.remainingMinor = details.remainingMinor;
    this.classCount = details.classCount;
    this.seriesCount = details.seriesCount;
    this.usageCount = details.usageCount;
    this.changedAt = details.changedAt;
    this.changedBy = details.changedBy;
    this.suggestions = details.suggestions;
    this.current = details.current;
  }
}

/** Read `code`, `field` and `items` from a parsed problem body, ignoring wrong types. */
export function problemDetails(problem: Record<string, unknown>): ProblemDetails {
  return {
    code: typeof problem.code === 'string' ? problem.code : undefined,
    field: typeof problem.field === 'string' ? problem.field : undefined,
    items: Array.isArray(problem.items) ? (problem.items as ProblemItem[]) : undefined,
    remainingMinor:
      typeof problem.remainingMinor === 'number' && Number.isInteger(problem.remainingMinor)
        ? problem.remainingMinor
        : undefined,
    classCount: count(problem.classCount),
    seriesCount: count(problem.seriesCount),
    usageCount: count(problem.usageCount),
    changedAt: typeof problem.changedAt === 'string' ? problem.changedAt : undefined,
    changedBy: changedBy(problem.changedBy),
    suggestions: suggestions(problem.suggestions),
    current:
      typeof problem.current === 'object' && problem.current !== null ? problem.current : undefined,
  };
}

function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) ? value : undefined;
}

function suggestions(value: unknown): ColorSuggestions | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const result: ColorSuggestions = {};
  for (const key of ['main', 'accent', 'secondary'] as const) {
    const colour = (value as Record<string, unknown>)[key];
    if (typeof colour === 'string') result[key] = colour;
  }
  return result;
}

function changedBy(value: unknown): ProblemChangedBy | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { userId, displayName } = value as Record<string, unknown>;
  return {
    userId: typeof userId === 'string' ? userId : undefined,
    displayName: typeof displayName === 'string' ? displayName : null,
  };
}

export function createPublicCatalogClient(baseUrl: string, fetcher: typeof fetch = fetch) {
  let normalizedBaseUrl: URL;
  try {
    normalizedBaseUrl = new URL(baseUrl);
  } catch {
    throw new Error('EXPO_PUBLIC_API_BASE_URL must be an absolute URL.');
  }

  if (!['http:', 'https:'].includes(normalizedBaseUrl.protocol)) {
    throw new Error('EXPO_PUBLIC_API_BASE_URL must use HTTP or HTTPS.');
  }

  const basePath = normalizedBaseUrl.pathname.replace(/\/+$/, '');
  const request = async <T>(path: string, signal?: AbortSignal): Promise<T> => {
    const response = await fetcher(new URL(`${basePath}/api/v1${path}`, normalizedBaseUrl.origin), {
      headers: { Accept: 'application/json' },
      signal,
    });

    if (!response.ok) {
      let message = `Request failed (${response.status}).`;
      try {
        const body: unknown = await response.json();
        if (typeof body === 'object' && body !== null) {
          const problem = body as Record<string, unknown>;
          const detail = typeof problem.detail === 'string' ? problem.detail : undefined;
          const title = typeof problem.title === 'string' ? problem.title : undefined;
          message = detail ?? title ?? message;
        }
      } catch {
        // Keep the HTTP status when the server returns a non-JSON error body.
      }
      throw new ApiError(message, response.status);
    }

    return (await response.json()) as T;
  };

  return {
    getStudio: (signal?: AbortSignal) => request<Studio>('/studio', signal),
    getPages: (signal?: AbortSignal) => request<Page<ContentPage>>('/pages', signal),
    getPage: (slug: string, signal?: AbortSignal) =>
      request<ContentPage>(`/pages/${encodeURIComponent(slug)}`, signal),
    getNews: (signal?: AbortSignal) => request<Page<NewsPost>>('/news', signal),
    getClasses: (query: ClassQuery = {}, signal?: AbortSignal) => {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(query)) {
        if (value !== undefined && value !== '') params.set(key, String(value));
      }
      const search = params.toString();
      return request<Page<ClassSession>>(`/classes${search ? `?${search}` : ''}`, signal);
    },
    listClassLevels: (signal?: AbortSignal) =>
      request<{ items: ClassLevel[] }>('/class-levels', signal),
    getPresentation: (signal?: AbortSignal) => request<Presentation>('/presentation', signal),
    listTeacherProfiles: (signal?: AbortSignal) =>
      request<{ items: TeacherProfile[] }>('/teachers', signal),
    listPassOffers: (signal?: AbortSignal) =>
      request<{ items: PassOffer[] }>('/pass-offers', signal),
    getClass: (id: string, signal?: AbortSignal) =>
      request<ClassSession>(`/classes/${encodeURIComponent(id)}`, signal),
  };
}

export type PublicCatalogClient = ReturnType<typeof createPublicCatalogClient>;
