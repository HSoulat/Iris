import type { LocalizedText } from './localized';
import type {
  ClassLevel,
  ClassSession,
  ContentPage,
  NewsPost,
  Page,
  Studio,
} from './public-catalog';
import type { PassOffer } from './student';
import { createRequester, type StudentAuth } from './student';

export interface ChangeProposal {
  id: string;
  classId: string;
  affectedBookingCount: number;
  changes: Record<string, unknown>;
  status: 'pending_confirmation' | 'confirmed' | 'rejected';
}

export interface ClassInput {
  title: string;
  description?: string;
  teacherId?: string;
  /** Optional English version; null or empty clears it (FR-051). */
  titleEn?: string | null;
  descriptionEn?: string | null;
  levelId?: string | null;
  startsAt: string;
  endsAt: string;
  /** A studio location ID (feature 004); null clears it. Replaces the free-text `location`. */
  locationId?: string | null;
  capacity: number;
  priceMinor?: number;
}

/** A new class level: French name required, English optional (FR-064). */
export interface ClassLevelInput {
  nameFr: string;
  nameEn?: string | null;
}

export type ClassLevelChanges = Partial<ClassLevelInput> & { status?: ClassLevel['status'] };

/** A studio location teachers pick when scheduling (feature 004, FR-029). */
export interface Location {
  id: string;
  name: string;
  status: 'active' | 'inactive';
  position: number;
}

/** Planning list filters (feature 004); `from`/`to` are instants, `to` exclusive. */
export interface PlanningQuery {
  from: string;
  to: string;
  /** Owner: only their own classes. Professors always get only their own. */
  mine?: boolean;
  teacher?: string;
  level?: string;
  location?: string;
  includeArchived?: boolean;
  /** Prefix search on the class title (FR-028). */
  q?: string;
  /** One status; `archived` implies archived classes are wanted. */
  status?: 'scheduled' | 'cancelled' | 'completed' | 'archived';
  cursor?: string;
  limit?: number;
}

/** Cursor paging shared by every admin list: pages of 50 by default (FR-028). */
export interface AdminListPaging {
  cursor?: string;
  limit?: number;
}

/** Admin pages and news: prefix search on the title, one status. */
export interface ContentListQuery extends AdminListPaging {
  q?: string;
  status?: 'draft' | 'published' | 'archived';
}

/** Pass offers: prefix search on the name, one status. */
export interface OfferListQuery extends AdminListPaging {
  q?: string;
  status?: 'draft' | 'published' | 'archived';
}

/** Vouchers: the stored status; a listed voucher may still report locked or expired. */
export interface VoucherListQuery extends AdminListPaging {
  /** Feature 007: codes containing the text anywhere, ignoring case (at most 64 characters). */
  q?: string;
  status?: 'active' | 'inactive';
  /** Feature 007: the derived status (first match wins, spec FR-021). */
  displayStatus?: VoucherDisplayStatus;
}

/** Invitations: prefix search on the invited address. */
export interface InvitationListQuery extends AdminListPaging {
  q?: string;
}

/** Audit events: `eventType` is a prefix; `from` inclusive and `to` exclusive (instants). */
export interface AuditEventQuery extends AdminListPaging {
  eventType?: string;
  actorId?: string;
  subjectId?: string;
  from?: string;
  to?: string;
}

/** Class roster: one booking status. */
export interface RosterQuery extends AdminListPaging {
  status?: 'pending_payment' | 'confirmed' | 'attended' | 'absent';
}

/** `?a=b&…` for the defined values of a query object, or an empty string. */
function queryString(params?: object): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params ?? {})) {
    if (value !== undefined && value !== null) query.set(key, String(value));
  }
  const text = query.toString();
  return text ? `?${text}` : '';
}

/** List methods take `(query?, signal?)`; a bare `AbortSignal` first argument still works. */
function listArgs<Q extends object>(
  first?: Q | AbortSignal,
  second?: AbortSignal,
): [Q | undefined, AbortSignal | undefined] {
  return first instanceof AbortSignal ? [undefined, first] : [first, second];
}

/** One interval checked for overlaps, as instants. */
export interface ConflictInterval {
  startsAt: string;
  endsAt: string;
}

/** Ask which scheduled classes overlap these intervals for a teacher or a location. */
export interface ConflictQuery {
  intervals: ConflictInterval[];
  teacherId: string;
  locationId?: string | null;
  /** The class being edited, so it does not conflict with itself. */
  excludeClassIds?: string[];
}

/**
 * An overlapping scheduled class. For a professor, another teacher's class at the same
 * location has `classId`, `title` and `teacherName` set to null (research §5).
 */
export interface Conflict {
  reasons: Array<'teacher' | 'location'>;
  startsAt: string;
  endsAt: string;
  locationName: string | null;
  classId: string | null;
  title: LocalizedText | null;
  teacherName: string | null;
}

/** One entry per requested interval, in the same order. */
export interface ConflictResult {
  items: Array<{ conflicts: Conflict[] }>;
}

/** A class as Planning sees it: the public fields plus series and teacher state (feature 004). */
export interface AdminClass extends ClassSession {
  locationId: string | null;
  seriesId: string | null;
  /** 1…N within the series. */
  seriesPosition: number | null;
  seriesSize: number | null;
  /** Edited on its own, so a later "this and following" edit will overwrite it. */
  seriesCustomized: boolean;
  /** False when the teaching account was deactivated. */
  teacherActive: boolean;
}

/** A weekly series to preview or create (feature 004, US4); times are studio wall time. */
export interface ClassSeriesInput {
  title: string;
  titleEn?: string | null;
  description?: string;
  descriptionEn?: string | null;
  levelId?: string | null;
  teacherId?: string | null;
  locationId?: string | null;
  capacity: number;
  priceMinor?: number;
  /** Studio-local date (`YYYY-MM-DD`) of the first class; its weekday repeats. */
  firstDate: string;
  /** Studio wall-clock start, `HH:MM` in 5-minute steps. */
  startTime: string;
  durationMinutes: number;
  /** 2–52 classes. */
  count: number;
}

/** The dates of a series before it exists, each with its problem codes and conflicts. */
export interface ClassSeriesPreview {
  timezone: string;
  items: Array<{
    position: number;
    startsAt: string;
    endsAt: string;
    /** Problem codes such as `class.start_in_past`; translated with `planning.errors.*`. */
    problems: string[];
    conflicts: Conflict[];
  }>;
}

/** A series rule: ISO weekday (1 = Monday), wall-clock start, and duration. */
export interface ClassSeries {
  id: string;
  weekday: number;
  startTime: string;
  durationMinutes: number;
  timezone: string;
  classCount: number;
}

/** Fields a "this and following classes" change may set; rule fields split the series. */
export interface SeriesChanges
  extends Partial<
    Pick<
      ClassInput,
      'title' | 'titleEn' | 'description' | 'descriptionEn' | 'levelId' | 'teacherId' | 'locationId'
    >
  > {
  capacity?: number;
  priceMinor?: number;
  weekday?: number;
  startTime?: string;
  durationMinutes?: number;
}

/** A reviewed series change or cancellation; nothing is applied until it is confirmed. */
export interface SeriesChangeProposal {
  id: string;
  seriesId: string;
  kind: 'change' | 'cancel';
  status: 'pending_confirmation' | 'confirmed' | 'rejected';
  affectedBookingCount: number;
  overwritesCustomizedCount: number;
  items: Array<{
    classId: string;
    position: number;
    /** The new times when the change reschedules the class. */
    startsAt: string;
    endsAt: string;
    bookedCount: number;
    /** The class was changed on its own; this change will overwrite it. */
    customized: boolean;
    conflicts: Conflict[];
  }>;
  /** Set after confirming a weekday, start, or duration change (the series was split). */
  newSeriesId: string | null;
}

/** Editable page fields: French is required, English optional and cleared with null (FR-051). */
export interface PageInput {
  slug: string;
  title: string;
  titleEn?: string | null;
  body: string;
  bodyEn?: string | null;
  navigationLabel?: string | null;
  navigationLabelEn?: string | null;
  navigationPosition?: number;
  status: 'draft' | 'published';
}

export type PageChanges = Partial<Omit<PageInput, 'status'>> & {
  status?: 'draft' | 'published' | 'archived';
};

export interface NewsInput {
  title: string;
  titleEn?: string | null;
  body: string;
  bodyEn?: string | null;
  status: 'draft' | 'published';
}

export interface NewsChanges {
  title?: string;
  titleEn?: string | null;
  body?: string;
  bodyEn?: string | null;
  status?: 'draft' | 'published' | 'archived';
}

/** Owner-editable studio identity and settings (FR-001, FR-009). */
export interface StudioChanges {
  name?: string;
  description?: string;
  timezone?: string;
  currency?: string;
  location?: Record<string, unknown>;
  /** Feature 007: false hides English everywhere. */
  secondaryLanguageEnabled?: boolean;
}

export type AttendanceMark = 'attended' | 'absent';

/** Why the attendance list is read-only for the caller (feature 007, spec FR-016c). */
export type AttendanceReadOnlyReason = 'cancelled' | 'not_started' | 'window_closed';

/** Class header of the roster (feature 007). */
export interface RosterClass {
  id: string;
  title: LocalizedText;
  startsAt: string;
  endsAt: string;
  status: 'scheduled' | 'completed' | 'cancelled' | 'archived';
  /** End of the professor window; null for the owner. */
  attendanceEditableUntil: string | null;
  /** Feature 012: attendance opens 30 minutes before the class start. */
  attendanceOpensAt: string;
  readOnlyReason: AttendanceReadOnlyReason | null;
}

/** Feature 012: the professor's current class for the attendance shortcut. */
export interface MyCurrentClass {
  outcome: 'in_progress' | 'starting_soon' | 'just_ended' | 'next' | 'none';
  class: { id: string; title: LocalizedText; startsAt: string; endsAt: string } | null;
}

export interface RosterAttendee {
  bookingId: string;
  /** Feature 011: the id the roster contact details are requested with. */
  studentId: string;
  name: string;
  /** Null for a deleted student account (feature 007). */
  email: string | null;
  /** Feature 007 (FR-040): the client shows "Former student". */
  deletedStudent?: boolean;
  /** Feature 007: null = not marked. */
  attendanceStatus: AttendanceMark | null;
  bookingStatus: string;
  paymentStatus: string;
}

export interface AttendanceResult {
  classId: string;
  records: Array<{ bookingId: string; status: AttendanceMark; recordedAt: string }>;
  /** Counts of this request (feature 007). */
  attended?: number;
  absent?: number;
  cleared?: number;
  /** Bookings no longer markable; the other rows were saved. */
  skipped?: Array<{ bookingId: string; reason: 'cancelled' | 'pending_payment' | 'not_found' }>;
}

export interface ClassCancellationStatus {
  classId: string;
  status: 'processing' | 'completed' | 'failed';
  affectedBookingCount: number;
  refundCount: number;
  passRestorationCount: number;
}

/** Derived voucher status, first match wins (feature 007, spec FR-021). */
export type VoucherDisplayStatus =
  | 'active'
  | 'not_yet_valid'
  | 'expired'
  | 'used_up'
  | 'deactivated';

export interface Voucher {
  id: string;
  /** Feature 007: the stored display code (always set; pre-007 vouchers are not listed). */
  code: string;
  displayStatus?: VoucherDisplayStatus;
  /** Feature 007: redeemed plus reserved uses. */
  redemptionCount?: number;
  /** Feature 007: null without a limit. */
  remainingRedemptions?: number | null;
  discountType: 'fixed' | 'percentage';
  discountValue: number;
  currency: string | null;
  /** `locked`: refused after 20 rejected attempts until the owner re-enables it (FR-022). */
  status: 'active' | 'inactive' | 'expired' | 'locked';
  eligibility?: VoucherEligibility;
  validFrom?: string;
  validUntil: string | null;
  redemptionLimit?: number;
  /** Uses allowed per student (default 1), never above `redemptionLimit`. */
  perStudentLimit?: number;
}

export type VoucherEligibility = 'all' | 'class_booking' | 'session_pass';

export interface OfferStatus {
  passOffers: Array<{ offerId: string; status: string; redemptionCount?: number }>;
  vouchers: Array<{ voucherId: string; status: string; redemptionCount?: number }>;
}

export interface AuditEvent {
  id: string;
  actorId: string | null;
  subjectId: string | null;
  eventType: string;
  occurredAt: string;
  requestId: string;
}

export interface TeacherInvitation {
  id: string;
  email: string;
  expiresAt: string;
  /** `locked`: refused after 20 rejected attempts until the owner re-enables it (FR-022). */
  status: 'pending' | 'locked' | 'accepted' | 'expired' | 'revoked';
  acceptUrl?: string | null;
  invitationToken?: string | null;
  /** Whether the link was emailed; anything but `sent` means the owner shares it. */
  emailDelivery?: 'sent' | 'not_configured' | 'failed' | 'unavailable';
}

export interface TeacherAccount {
  id: string;
  displayName: string;
  email: string;
  role: 'owner' | 'professor';
  /** `revoking`: sign-in disabled while future classes are reassigned or cancelled. */
  status: 'active' | 'revoking' | 'revoked';
}

/** Owner/professor administration. The server enforces every permission shown here. */
export function createTeacherClient(
  baseUrl: string,
  auth: StudentAuth,
  fetcher: typeof fetch = fetch,
) {
  const { send, json } = createRequester(baseUrl, auth, fetcher);
  const id = encodeURIComponent;

  return {
    getAdminStudio: async (signal?: AbortSignal) =>
      json<Studio>(await send('GET', '/admin/studio', { signal })),
    updateStudio: async (changes: StudioChanges) =>
      json<Studio>(await send('PATCH', '/admin/studio', { body: changes })),
    /** One page of Planning classes starting in `[from, to)`; follow `page.nextCursor`. */
    listPlanningClasses: async (params: PlanningQuery, signal?: AbortSignal) => {
      return json<Page<AdminClass>>(
        await send('GET', `/admin/classes${queryString(params)}`, { signal }),
      );
    },
    /** One class in any status, archived included (owner, or its assigned professor). */
    getAdminClass: async (classId: string, signal?: AbortSignal) =>
      json<AdminClass>(await send('GET', `/admin/classes/${id(classId)}`, { signal })),
    checkConflicts: async (query: ConflictQuery, signal?: AbortSignal) =>
      json<ConflictResult>(await send('POST', '/admin/classes/conflicts', { body: query, signal })),
    listLocations: async (signal?: AbortSignal) =>
      json<{ items: Location[] }>(await send('GET', '/locations', { signal })),
    listAdminLocations: async (signal?: AbortSignal) =>
      json<{ items: Location[] }>(await send('GET', '/admin/locations', { signal })),
    createLocation: async (name: string) =>
      json<Location>(await send('POST', '/admin/locations', { body: { name } })),
    updateLocation: async (
      locationId: string,
      changes: { name?: string; status?: Location['status'] },
    ) =>
      json<Location>(await send('PATCH', `/admin/locations/${id(locationId)}`, { body: changes })),
    /** Owner, recent MFA. 409 `location_in_use` carries `classCount` and `seriesCount`. */
    deleteLocation: async (locationId: string) => {
      await send('DELETE', `/admin/locations/${id(locationId)}`);
    },
    reorderLocations: async (locationIds: string[]) => {
      await send('PUT', '/admin/locations/order', { body: { locationIds } });
    },
    /** Owner: every level, active and retired, in display order. */
    listAdminClassLevels: async (signal?: AbortSignal) =>
      json<{ items: ClassLevel[] }>(await send('GET', '/admin/class-levels', { signal })),
    createClassLevel: async (input: ClassLevelInput) =>
      json<ClassLevel>(await send('POST', '/admin/class-levels', { body: input })),
    /** Rename (visible at once on every class using it) or retire/reactivate a level. */
    updateClassLevel: async (levelId: string, changes: ClassLevelChanges) =>
      json<ClassLevel>(
        await send('PATCH', `/admin/class-levels/${id(levelId)}`, { body: changes }),
      ),
    /** The full display order, every level exactly once. */
    reorderClassLevels: async (levelIds: string[]) => {
      await send('PUT', '/admin/class-levels/order', { body: { levelIds } });
    },
    previewSeries: async (input: ClassSeriesInput, signal?: AbortSignal) =>
      json<ClassSeriesPreview>(
        await send('POST', '/class-series/preview', { body: input, signal }),
      ),
    /** Creates every class at once; reuse one key per open form so a retry never doubles. */
    createSeries: async (input: ClassSeriesInput, idempotencyKey: string) =>
      json<{ series: ClassSeries; classes: AdminClass[] }>(
        await send('POST', '/class-series', { body: input, idempotencyKey }),
      ),
    proposeSeriesChange: async (
      seriesId: string,
      fromClassId: string,
      fromClassVersion: number,
      changes: SeriesChanges,
    ) =>
      json<SeriesChangeProposal>(
        await send('POST', `/class-series/${id(seriesId)}/change-proposals`, {
          body: { fromClassId, fromClassVersion, changes },
        }),
      ),
    proposeSeriesCancel: async (
      seriesId: string,
      fromClassId: string,
      fromClassVersion: number,
      reason: string,
      idempotencyKey: string,
    ) =>
      json<SeriesChangeProposal>(
        await send('POST', `/class-series/${id(seriesId)}/cancel`, {
          body: { fromClassId, fromClassVersion, reason, acknowledgeAffectedStudents: true },
          idempotencyKey,
        }),
      ),
    confirmSeriesProposal: async (seriesId: string, proposalId: string) =>
      json<SeriesChangeProposal>(
        await send(
          'POST',
          `/class-series/${id(seriesId)}/change-proposals/${id(proposalId)}/confirm`,
        ),
      ),
    createClass: async (input: ClassInput) =>
      json<ClassSession>(await send('POST', '/classes', { body: input })),
    updateClass: async (classId: string, version: number, changes: Partial<ClassInput>) =>
      json<ClassSession | ChangeProposal>(
        await send('PATCH', `/classes/${id(classId)}`, { body: changes, ifMatch: `"${version}"` }),
      ),
    confirmChange: async (classId: string, proposalId: string) =>
      json<ClassSession>(
        await send('POST', `/classes/${id(classId)}/change-proposals/${id(proposalId)}/confirm`),
      ),
    archiveClass: async (classId: string, version: number) => {
      await send('DELETE', `/classes/${id(classId)}`, { ifMatch: `"${version}"` });
    },
    cancelClass: async (classId: string, reason: string, idempotencyKey: string) =>
      json<ClassCancellationStatus>(
        await send('POST', `/classes/${id(classId)}/cancel`, {
          body: { acknowledgeAffectedStudents: true, reason },
          idempotencyKey,
        }),
      ),
    getCancellation: async (classId: string, signal?: AbortSignal) =>
      json<ClassCancellationStatus>(
        await send('GET', `/classes/${id(classId)}/cancellation`, { signal }),
      ),
    /** Feature 012: the caller's current class (never cached). */
    getMyCurrentClass: async (signal?: AbortSignal) =>
      json<MyCurrentClass>(await send('GET', '/me/teaching/current-class', { signal })),
    /**
     * One page of the roster, oldest booking first; follow `page.nextCursor`. `etag` is the
     * class attendance version (send it back as `ifMatch` when saving), null if absent.
     */
    getRoster: async (classId: string, query?: RosterQuery | AbortSignal, signal?: AbortSignal) => {
      const [params, abort] = listArgs(query, signal);
      const response = await send('GET', `/classes/${id(classId)}/roster${queryString(params)}`, {
        signal: abort,
      });
      return {
        ...(await json<{
          classId: string;
          class: RosterClass;
          attendees: RosterAttendee[];
          page: { nextCursor: string | null };
        }>(response)),
        etag: response.headers.get('ETag'),
      };
    },
    /**
     * `options.ifMatch` is the `etag` of the roster (or of the previous batch); a stale one is
     * refused with 412 `attendance_version_conflict`. Only the owner may send `not_marked`.
     */
    recordAttendance: async (
      classId: string,
      records: Array<{ bookingId: string; status: AttendanceMark | 'not_marked' }>,
      options: { ifMatch?: string } = {},
    ) => {
      const response = await send('PUT', `/classes/${id(classId)}/attendance`, {
        body: { records },
        ifMatch: options.ifMatch,
      });
      return {
        ...(await json<AttendanceResult>(response)),
        etag: response.headers.get('ETag'),
      };
    },
    listPages: async (query?: ContentListQuery | AbortSignal, signal?: AbortSignal) => {
      const [params, abort] = listArgs(query, signal);
      return json<Page<ContentPage>>(
        await send('GET', `/admin/pages${queryString(params)}`, { signal: abort }),
      );
    },
    createPage: async (input: PageInput) =>
      json<ContentPage>(await send('POST', '/admin/pages', { body: input })),
    updatePage: async (pageId: string, version: number, changes: PageChanges) =>
      json<ContentPage>(
        await send('PATCH', `/admin/pages/${id(pageId)}`, {
          body: changes,
          ifMatch: `"${version}"`,
        }),
      ),
    listNews: async (query?: ContentListQuery | AbortSignal, signal?: AbortSignal) => {
      const [params, abort] = listArgs(query, signal);
      return json<Page<NewsPost>>(
        await send('GET', `/admin/news${queryString(params)}`, { signal: abort }),
      );
    },
    createNews: async (input: NewsInput) =>
      json<NewsPost>(await send('POST', '/admin/news', { body: input })),
    updateNews: async (newsId: string, version: number, changes: NewsChanges) =>
      json<NewsPost>(
        await send('PATCH', `/admin/news/${id(newsId)}`, {
          body: changes,
          ifMatch: `"${version}"`,
        }),
      ),
    listAdminPassOffers: async (query?: OfferListQuery | AbortSignal, signal?: AbortSignal) => {
      const [params, abort] = listArgs(query, signal);
      return json<Page<PassOffer>>(
        await send('GET', `/admin/pass-offers${queryString(params)}`, { signal: abort }),
      );
    },
    createPassOffer: async (
      input: Omit<PassOffer, 'id' | 'status'> & { status: 'draft' | 'published' },
    ) => json<PassOffer>(await send('POST', '/pass-offers', { body: input })),
    updatePassOffer: async (
      offerId: string,
      changes: Partial<Omit<PassOffer, 'id' | 'currency'>>,
    ) => json<PassOffer>(await send('PATCH', `/pass-offers/${id(offerId)}`, { body: changes })),
    /** Owner, recent MFA. 409 `pass_offer_in_use` when a pass or checkout refers to the offer. */
    deletePassOffer: async (offerId: string) => {
      await send('DELETE', `/pass-offers/${id(offerId)}`);
    },
    listVouchers: async (query?: VoucherListQuery | AbortSignal, signal?: AbortSignal) => {
      const [params, abort] = listArgs(query, signal);
      return json<Page<Voucher>>(
        await send('GET', `/vouchers${queryString(params)}`, { signal: abort }),
      );
    },
    createVoucher: async (input: {
      code: string;
      discountType: 'fixed' | 'percentage';
      discountValue: number;
      currency?: string;
      eligibility?: VoucherEligibility;
      validFrom: string;
      validUntil?: string;
      redemptionLimit: number;
      perStudentLimit?: number;
    }) => json<Voucher>(await send('POST', '/vouchers', { body: input })),
    updateVoucher: async (
      voucherId: string,
      changes: {
        status?: 'active' | 'inactive';
        validUntil?: string;
        redemptionLimit?: number;
        perStudentLimit?: number;
      },
    ) => json<Voucher>(await send('PATCH', `/vouchers/${id(voucherId)}`, { body: changes })),
    /** Owner, recent MFA. 409 `voucher_in_use` once the voucher was redeemed or reserved. */
    deleteVoucher: async (voucherId: string) => {
      await send('DELETE', `/vouchers/${id(voucherId)}`);
    },
    unlockVoucher: async (voucherId: string) =>
      json<Voucher>(await send('POST', `/vouchers/${id(voucherId)}/unlock`)),
    getOfferStatus: async (signal?: AbortSignal): Promise<OfferStatus> => {
      const [passes, vouchers] = await Promise.all([
        send('GET', '/admin/pass-offer-status', { signal }),
        send('GET', '/admin/voucher-status', { signal }),
      ]);
      return {
        passOffers: (await json<{ items: OfferStatus['passOffers'] }>(passes)).items,
        vouchers: (await json<{ items: OfferStatus['vouchers'] }>(vouchers)).items,
      };
    },
    inviteTeacher: async (email: string, idempotencyKey: string) =>
      json<TeacherInvitation>(
        await send('POST', '/teacher-invitations', { body: { email }, idempotencyKey }),
      ),
    listInvitations: async (query?: InvitationListQuery | AbortSignal, signal?: AbortSignal) => {
      const [params, abort] = listArgs(query, signal);
      return json<Page<TeacherInvitation>>(
        await send('GET', `/teacher-invitations${queryString(params)}`, { signal: abort }),
      );
    },
    unlockInvitation: async (invitationId: string) =>
      json<TeacherInvitation>(
        await send('POST', `/teacher-invitations/${id(invitationId)}/unlock`),
      ),
    acceptInvitation: async (invitationToken: string) =>
      json<TeacherInvitation>(
        await send('POST', '/teacher-invitations/accept', { body: { invitationToken } }),
      ),
    listTeacherAccounts: async (signal?: AbortSignal) =>
      json<{ items: TeacherAccount[] }>(await send('GET', '/security/teachers', { signal })),
    /** Owner only, after verifying the professor's identity out of band (FR-009). */
    resetTeacherMfa: async (teacherId: string) => {
      await send('POST', `/teachers/${id(teacherId)}/mfa-resets`);
    },
    listAuditEvents: async (query?: AuditEventQuery | AbortSignal, signal?: AbortSignal) => {
      const [params, abort] = listArgs(query, signal);
      return json<Page<AuditEvent>>(
        await send('GET', `/security/audit-events${queryString(params)}`, { signal: abort }),
      );
    },
    startRevocation: async (teacherId: string) =>
      json<{ teacherId: string; signInDisabled: true; unresolvedClasses: ClassSession[] }>(
        await send('POST', `/teacher-revocations/${id(teacherId)}/start`),
      ),
    completeRevocation: async (teacherId: string) =>
      json<{ teacherId: string; status: string }>(
        await send('POST', `/teacher-revocations/${id(teacherId)}/complete`),
      ),
  };
}

export type TeacherClient = ReturnType<typeof createTeacherClient>;
