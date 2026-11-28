import type { PostalAddress } from './profile';
import { createRequester, type StudentAuth } from './student';

/** Contact details of a student on a class roster (feature 011); each field may be null. */
export interface RosterStudentContact {
  studentId: string;
  phone: string | null;
  address: PostalAddress | null;
  birthDate: string | null;
}

export interface GeocodeResult {
  label: string;
  lat: number;
  lon: number;
}

export interface GeocodeResults {
  items: GeocodeResult[];
}

/** Problem codes of the roster contact and geocode endpoints (`ApiError.code`). */
export const GEOCODE_PROBLEM_CODES = [
  'roster.student_not_found',
  'identity.unavailable',
  'geocode.rate_limited',
  'geocode.unavailable',
] as const;
export type GeocodeProblemCode = (typeof GEOCODE_PROBLEM_CODES)[number];

/** Operational figures for a studio-local period (feature 002, FR-026). */
export interface OperationalStats {
  bookings: number;
  cancellations: number;
  /** 0 to 1. */
  averageFillRate: number;
  waitlistOffersMade: number;
  waitlistOffersClaimed: number;
}

export type AttentionService = 'studio' | 'commerce' | 'identity';
export type AttentionSeverity = 'info' | 'warning' | 'critical';

export interface AttentionItem {
  kind:
    | 'change_confirmation_pending'
    | 'class_cancellation_processing'
    | 'class_cancellation_failed'
    | 'refund_failed'
    | 'pass_restoration_failed'
    | 'invitation_pending'
    | 'offboarding_in_progress'
    | 'account_deletion_stalled';
  count: number;
  severity: AttentionSeverity;
  label: string;
  /** Client route that resolves the item. */
  target: string;
}

const SEVERITY_RANK: Record<AttentionSeverity, number> = { critical: 0, warning: 1, info: 2 };

/**
 * Merge the per-service attention lists into one, most severe first (critical, warning, info).
 * The order within a severity follows the order of the lists and of the items in each list.
 */
export function mergeAttention(
  lists: ReadonlyArray<ReadonlyArray<AttentionItem>>,
): AttentionItem[] {
  return lists
    .flat()
    .map((item, index) => ({ item, index }))
    .sort(
      (a, b) =>
        SEVERITY_RANK[a.item.severity] - SEVERITY_RANK[b.item.severity] || a.index - b.index,
    )
    .map(({ item }) => item);
}

export function createAdminClient(
  baseUrl: string,
  auth: StudentAuth,
  fetcher: typeof fetch = fetch,
) {
  const { send, json } = createRequester(baseUrl, auth, fetcher);
  const id = encodeURIComponent;

  return {
    getOperationalStats: async (
      period: { fromDate: string; toDate: string },
      signal?: AbortSignal,
    ) => {
      const query = new URLSearchParams({ fromDate: period.fromDate, toDate: period.toDate });
      return json<OperationalStats>(await send('GET', `/admin/stats?${query}`, { signal }));
    },
    /** Items owned by one service; callers merge the three with `mergeAttention`. */
    listAttention: async (service: AttentionService, signal?: AbortSignal) =>
      (
        await json<{ items: AttentionItem[] }>(
          await send('GET', `/admin/attention/${service}`, { signal }),
        )
      ).items,
    /** Owner support actions (FR-055 to FR-058); each needs a reason and is audited first. */
    retryRefund: async (refundId: string, reason: string) => {
      await send('POST', `/admin/refunds/${id(refundId)}/retry`, { body: { reason } });
    },
    retryPassRestoration: async (restorationId: string, reason: string) => {
      await send('POST', `/admin/pass-restorations/${id(restorationId)}/retry`, {
        body: { reason },
      });
    },
    /** The 24-hour refund rule applies unless `refundOverride` is true (FR-056). */
    cancelBookingForStudent: async (
      bookingId: string,
      input: { reason: string; refundOverride?: boolean },
    ) => {
      await send('POST', `/admin/bookings/${id(bookingId)}/cancel`, {
        body: { reason: input.reason, refundOverride: input.refundOverride ?? false },
      });
    },
    /** `position` is 1-based within the class waitlist (FR-057). */
    moveWaitlistEntry: async (entryId: string, input: { position: number; reason: string }) => {
      await send('POST', `/admin/waitlist-entries/${id(entryId)}/move`, { body: input });
    },
    offerPlaceToWaitlistEntry: async (entryId: string, reason: string) => {
      await send('POST', `/admin/waitlist-entries/${id(entryId)}/offer`, { body: { reason } });
    },
    /** Phone, address and birth date of a student booked, waitlisted or attended in the class. */
    getRosterStudentContact: async (classId: string, studentId: string, signal?: AbortSignal) =>
      json<RosterStudentContact>(
        await send('GET', `/classes/${id(classId)}/roster/${id(studentId)}/contact`, { signal }),
      ),
    /** Address search for the map block; `q` has 3 to 200 characters, at most 5 results. */
    geocodeAddress: async (q: string, lang: 'fr' | 'en', signal?: AbortSignal) =>
      json<GeocodeResults>(
        await send('GET', `/admin/geocode?q=${id(q)}&lang=${id(lang)}`, { signal }),
      ),
  };
}

export type AdminClient = ReturnType<typeof createAdminClient>;
