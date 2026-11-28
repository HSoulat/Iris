import { ApiError, problemDetails, type Page, type ProblemDetails } from './public-catalog';

export interface CurrentUser {
  id: string;
  email: string;
  displayName: string;
  roles: Array<'student' | 'professor' | 'owner'>;
  /** Saved interface language, used for emails (FR-048). */
  preferredLanguage?: 'fr' | 'en';
  /** The student owes the current agreement and is redirected to accept it (FR-063). */
  agreementAcceptanceRequired?: boolean;
}

export interface Booking {
  id: string;
  classId: string;
  status: 'pending_payment' | 'confirmed' | 'cancelled' | 'attended' | 'absent' | 'expired';
  paymentStatus: 'pending' | 'confirmed' | 'failed' | 'refunded' | null;
  createdAt: string;
  expiresAt: string | null;
  cancellationOutcome: string | null;
}

export interface WaitlistEntry {
  id: string;
  classId: string;
  status: 'waiting' | 'offered' | 'converted' | 'expired' | 'withdrawn';
  queuePosition: number | null;
  offeredBookingId: string | null;
  offerExpiresAt: string | null;
  createdAt: string;
}

export interface Checkout {
  id: string;
  status: 'pending' | 'confirmed' | 'failed';
  amountMinor: number;
  currency: string;
  refundStatus: 'pending' | 'succeeded' | 'failed' | null;
  refundReason: string | null;
  providerRedirectUrl: string | null;
}

export interface StudentPass {
  id: string;
  remainingSessions: number;
  status: 'active' | 'exhausted' | 'expired' | 'refunded' | 'revoked';
  expiresAt: string;
}

export interface PassOffer {
  id: string;
  name: string;
  sessionCount: number;
  validityDays: number;
  priceMinor: number;
  currency: string;
  status: 'draft' | 'published' | 'archived';
}

/** One switch of the notification preferences (FR-016); `teaching`/`email` is mandatory. */
export interface NotificationPreference {
  category: string;
  channel: 'push' | 'email';
  enabled: boolean;
}

export interface VoucherQuote {
  accepted: boolean;
  rejectionReason: string | null;
  originalAmountMinor: number;
  discountAmountMinor: number;
  totalAmountMinor: number;
  currency: string;
}

export type BookingRequestResult =
  | { kind: 'booking'; booking: Booking }
  | { kind: 'waitlist'; entry: WaitlistEntry };

export type PassApplicationResult = { settled: boolean; booking: Booking };

/**
 * How requests authenticate. Native clients pass an OIDC access token; browsers rely on the
 * HttpOnly identity session cookie and send the CSRF token on state-changing requests.
 */
export type StudentAuth =
  | { kind: 'bearer'; getAccessToken: () => Promise<string | null> }
  | {
      kind: 'cookie';
      getCsrfToken: () => Promise<string | null>;
      /**
       * Drop the cached CSRF token and fetch a new one. Each fetch rotates the session's token,
       * so another tab can invalidate this one's; `send` calls this once after a 401.
       */
      refreshCsrfToken?: () => Promise<string | null>;
    };

/** Idempotency keys are generated once per user action and reused on retry. */
export function newIdempotencyKey(): string {
  const random = globalThis.crypto?.randomUUID?.();
  if (random) {
    return random;
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random()
    .toString(36)
    .slice(2)}`;
}

export function createRequester(baseUrl: string, auth: StudentAuth, fetcher: typeof fetch = fetch) {
  const root = new URL(baseUrl);
  const basePath = root.pathname.replace(/\/+$/, '');

  const send = async (
    method: 'GET' | 'POST' | 'DELETE' | 'PATCH' | 'PUT',
    path: string,
    options: {
      body?: unknown;
      /** Sent as-is instead of a JSON body (feature 005 image uploads). */
      rawBody?: Blob | ArrayBuffer | Uint8Array;
      /** Sent as multipart/form-data; the runtime adds the Content-Type with its boundary. */
      formBody?: FormData;
      idempotencyKey?: string;
      ifMatch?: string;
      signal?: AbortSignal;
    } = {},
  ): Promise<Response> => {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    } else if (options.rawBody !== undefined) {
      headers['Content-Type'] =
        options.rawBody instanceof Blob && options.rawBody.type
          ? options.rawBody.type
          : 'application/octet-stream';
    }
    if (options.idempotencyKey) {
      headers['Idempotency-Key'] = options.idempotencyKey;
    }
    if (options.ifMatch) {
      headers['If-Match'] = options.ifMatch;
    }
    if (auth.kind === 'bearer') {
      const token = await auth.getAccessToken();
      if (!token) {
        throw new ApiError('Sign in to continue.', 401);
      }
      headers.Authorization = `Bearer ${token}`;
    }
    const attempt = async (csrf: string | null): Promise<Response> => {
      const attemptHeaders = csrf ? { ...headers, 'X-CSRF-Token': csrf } : headers;
      return fetcher(new URL(`${basePath}/api/v1${path}`, root.origin), {
        method,
        headers: attemptHeaders,
        // JSON strings, Blobs, ArrayBuffers and FormData can all be sent twice.
        body:
          options.body === undefined
            ? ((options.rawBody ?? options.formBody) as BodyInit | undefined)
            : JSON.stringify(options.body),
        credentials: auth.kind === 'cookie' ? 'include' : 'omit',
        signal: options.signal,
      });
    };
    let response: Response;
    if (auth.kind === 'cookie' && method !== 'GET') {
      const csrf = await auth.getCsrfToken();
      response = await attempt(csrf);
      // A 401 on a write can mean another tab rotated the CSRF token; retry once with a new one.
      if (response.status === 401 && csrf && auth.refreshCsrfToken) {
        const fresh = await auth.refreshCsrfToken().catch(() => null);
        if (fresh) {
          response = await attempt(fresh);
        }
      }
    } else {
      response = await attempt(null);
    }
    if (!response.ok) {
      let message = `Request failed (${response.status}).`;
      let details: ProblemDetails = {};
      try {
        const problem = (await response.json()) as Record<string, unknown>;
        if (typeof problem.detail === 'string') {
          message = problem.detail;
        }
        details = problemDetails(problem);
      } catch {
        // Keep the HTTP status when the error body is not JSON.
      }
      throw new ApiError(message, response.status, details);
    }
    return response;
  };

  const json = async <T>(response: Response) => (await response.json()) as T;
  return { send, json };
}

export type Requester = ReturnType<typeof createRequester>;

export function createStudentClient(
  baseUrl: string,
  auth: StudentAuth,
  fetcher: typeof fetch = fetch,
) {
  const { send, json } = createRequester(baseUrl, auth, fetcher);

  return {
    getCurrentUser: async (signal?: AbortSignal) =>
      json<CurrentUser>(await send('GET', '/me', { signal })),
    updateMyPreferences: async (preferences: { preferredLanguage: 'fr' | 'en' }) => {
      await send('PATCH', '/me/preferences', { body: preferences });
    },
    /** Absolute URL of a booking's calendar entry; the title follows `lang` (FR-021). */
    getCalendarEntryUrl: (bookingId: string, lang: 'fr' | 'en' = 'fr') =>
      calendarEntryUrl(baseUrl, bookingId, lang),
    requestBooking: async (classId: string, idempotencyKey: string) => {
      const response = await send('POST', `/classes/${encodeURIComponent(classId)}/bookings`, {
        idempotencyKey,
      });
      return response.status === 202
        ? ({ kind: 'waitlist', entry: await json<WaitlistEntry>(response) } as const)
        : ({ kind: 'booking', booking: await json<Booking>(response) } as const);
    },
    listBookings: async (signal?: AbortSignal) =>
      json<Page<Booking>>(await send('GET', '/bookings', { signal })),
    getBooking: async (bookingId: string, signal?: AbortSignal) =>
      json<Booking>(await send('GET', `/bookings/${encodeURIComponent(bookingId)}`, { signal })),
    cancelBooking: async (bookingId: string, idempotencyKey: string) =>
      json<Booking>(
        await send('POST', `/bookings/${encodeURIComponent(bookingId)}/cancel`, {
          idempotencyKey,
        }),
      ),
    listWaitlist: async (signal?: AbortSignal) =>
      json<Page<WaitlistEntry>>(await send('GET', '/waitlist', { signal })),
    withdrawFromWaitlist: async (entryId: string, idempotencyKey: string) =>
      json<WaitlistEntry>(
        await send('DELETE', `/waitlist/${encodeURIComponent(entryId)}`, { idempotencyKey }),
      ),
    startCheckout: async (
      input: {
        purchaseType: 'class_booking' | 'session_pass';
        purchaseReference: string;
        returnUrl: string;
        voucherCode?: string;
      },
      idempotencyKey: string,
    ) => json<Checkout>(await send('POST', '/checkouts', { body: input, idempotencyKey })),
    getCheckout: async (checkoutId: string, signal?: AbortSignal) =>
      json<Checkout>(await send('GET', `/checkouts/${encodeURIComponent(checkoutId)}`, { signal })),
    applyPass: async (
      bookingId: string,
      passId: string,
      idempotencyKey: string,
    ): Promise<PassApplicationResult> => {
      const response = await send('POST', `/bookings/${encodeURIComponent(bookingId)}/apply-pass`, {
        body: { passId },
        idempotencyKey,
      });
      // 202 means settlement is still pending; never present it as confirmed.
      return { settled: response.status === 200, booking: await json<Booking>(response) };
    },
    registerDevice: async (platform: 'ios' | 'android', providerToken: string) =>
      json<{ id: string; platform: string; createdAt: string }>(
        await send('POST', '/devices', { body: { platform, providerToken } }),
      ),
    revokeDevice: async (deviceId: string) => {
      await send('DELETE', `/devices/${encodeURIComponent(deviceId)}`);
    },
    createRealtimeTicket: async () =>
      json<{ ticket: string; expiresAt: string }>(await send('POST', '/realtime-tickets')),
    listPassOffers: async (signal?: AbortSignal) =>
      json<{ items: PassOffer[] }>(await send('GET', '/pass-offers', { signal })),
    validateVoucher: async (input: {
      code: string;
      purchaseType: 'class_booking' | 'session_pass';
      purchaseReference: string;
    }) => json<VoucherQuote>(await send('POST', '/vouchers/validate', { body: input })),
    refundPass: async (passId: string, idempotencyKey: string) => {
      await send('POST', `/passes/${encodeURIComponent(passId)}/refund`, { idempotencyKey });
    },
    listPasses: async (signal?: AbortSignal) =>
      json<{ items: StudentPass[] }>(await send('GET', '/passes', { signal })),
    getNotificationPreferences: async (signal?: AbortSignal) =>
      json<{ preferences: NotificationPreference[] }>(
        await send('GET', '/notification-preferences', { signal }),
      ),
    /** Send only the switches that changed; the response is the full, current set. */
    updateNotificationPreferences: async (preferences: NotificationPreference[]) =>
      json<{ preferences: NotificationPreference[] }>(
        await send('PUT', '/notification-preferences', { body: { preferences } }),
      ),
  };
}

export type StudentClient = ReturnType<typeof createStudentClient>;

export function calendarEntryUrl(
  baseUrl: string,
  bookingId: string,
  lang: 'fr' | 'en' = 'fr',
): string {
  const root = new URL(baseUrl);
  const basePath = root.pathname.replace(/\/+$/, '');
  return new URL(
    `${basePath}/api/v1/bookings/${encodeURIComponent(bookingId)}/calendar.ics?lang=${lang}`,
    root.origin,
  ).toString();
}
