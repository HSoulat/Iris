import type { Page, Route } from '@playwright/test';

import { MOCK_USERS } from './auth';
import { defaultClasses, mockCatalog, mockClass, parisTime } from './catalog-mocks';

/**
 * Route-mocked signed-in student (moved out of booking.spec.ts so other specs share it):
 * `asStudent` serves `/me`, passes, bookings, waitlist, booking, payment and cancel endpoints
 * from an in-memory `StudentState`, and keeps a quiet live-updates socket.
 */

export type Booking = {
  id: string;
  classId: string;
  status: 'pending_payment' | 'confirmed' | 'cancelled' | 'expired';
  paymentStatus: 'pending' | 'confirmed' | 'failed' | 'refunded' | null;
  createdAt: string;
  expiresAt: string | null;
  cancellationOutcome: string | null;
};

export type StudentState = {
  bookings: Booking[];
  waitlist: unknown[];
  passes: Array<{ id: string; remainingSessions: number; status: string; expiresAt: string }>;
  /** When set, `GET /passes` fails with this status (friendly error states, SC-008). */
  passesStatus?: number;
  offers: unknown[];
  preferences: Array<{ category: string; channel: 'push' | 'email'; enabled: boolean }>;
  savedPreferences: unknown[];
  cancelled: string[];
  calendarRequests: string[];
  /** Sends a live-update frame once the page's socket is connected. */
  push: ((frame: unknown) => void) | null;
  /** When set, `GET /me` answers 401 (a visitor who has not signed in yet). */
  signedOut?: boolean;
  /** The signed-in account `GET /me` answers with (default: the student). */
  user?: keyof typeof MOCK_USERS;
  /** The class catalogue the mocks serve; booking a class takes one spot. */
  classes: ReturnType<typeof mockClass>[];
  /** Whether `POST /vouchers/validate` accepts the code. */
  voucherAccepted: boolean;
  /** Bodies of `POST /checkouts`, in order. */
  checkouts: Array<{ purchaseReference: string; returnUrl: string; voucherCode?: string }>;
  /** Class ids for which `POST /classes/{id}/bookings` was called. */
  bookingRequests: string[];
};

export const LATER = mockClass('class-later', {
  title: 'Hatha du samedi',
  at: parisTime(5, 10),
  priceMinor: 1500,
});
export const SOON = mockClass('class-soon', {
  title: 'Flow express',
  at: new Date(Date.now() + 3 * 3_600_000),
  priceMinor: 1500,
});

export function booking(id: string, classId: string, extra: Partial<Booking> = {}): Booking {
  return {
    id,
    classId,
    status: 'confirmed',
    paymentStatus: 'confirmed',
    createdAt: new Date().toISOString(),
    expiresAt: null,
    cancellationOutcome: null,
    ...extra,
  };
}

export async function asStudent(
  page: Page,
  initial: Partial<StudentState> = {},
): Promise<StudentState> {
  const state: StudentState = {
    bookings: [],
    waitlist: [],
    passes: [],
    offers: [],
    preferences: ['bookings', 'waitlist', 'payments', 'teaching'].flatMap((category) =>
      (['push', 'email'] as const).map((channel) => ({ category, channel, enabled: true })),
    ),
    savedPreferences: [],
    cancelled: [],
    calendarRequests: [],
    push: null,
    classes: [...defaultClasses(), { ...LATER }, { ...SOON }],
    voucherAccepted: true,
    checkouts: [],
    bookingRequests: [],
    ...initial,
  };
  await mockCatalog(page, { classes: state.classes });
  // Registered after the catalog mocks, so these take precedence; anything else falls back.
  await page.route('**/api/v1/**', async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const json = (status: number, body: unknown) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/api/v1/me') {
      return state.signedOut
        ? json(401, { title: 'Unauthorized', status: 401 })
        : json(200, MOCK_USERS[state.user ?? 'student']);
    }
    if (path === '/api/v1/auth/csrf') return json(200, { csrfToken: 'csrf' });
    if (path === '/api/v1/realtime-tickets')
      return json(201, { ticket: 't', expiresAt: '2099-01-01T00:00:00Z' });
    if (path === '/api/v1/passes') {
      return state.passesStatus
        ? json(state.passesStatus, {
            title: 'Service Unavailable',
            status: state.passesStatus,
            detail: 'upstream down',
          })
        : json(200, { items: state.passes });
    }
    if (path === '/api/v1/pass-offers') return json(200, { items: state.offers });
    if (path === '/api/v1/notification-preferences') {
      if (request.method() === 'PUT') {
        const body = request.postDataJSON() as { preferences: StudentState['preferences'] };
        state.savedPreferences.push(body);
        for (const change of body.preferences) {
          const found = state.preferences.find(
            (p) => p.category === change.category && p.channel === change.channel,
          );
          if (found) found.enabled = change.enabled;
        }
      }
      return json(200, { preferences: state.preferences });
    }
    if (path === '/api/v1/waitlist')
      return json(200, { items: state.waitlist, page: { nextCursor: null } });
    if (path === '/api/v1/bookings')
      return json(200, { items: state.bookings, page: { nextCursor: null } });
    const reserve = /^\/api\/v1\/classes\/([^/]+)\/bookings$/.exec(path);
    if (reserve && request.method() === 'POST') {
      const item = state.classes.find((c) => c.id === reserve[1]);
      if (!item) return json(404, { title: 'Not Found', status: 404 });
      state.bookingRequests.push(item.id);
      item.availableCount -= 1;
      item.bookedCount += 1;
      const created = booking(`b-${state.bookings.length + 1}`, item.id, {
        status: 'pending_payment',
        paymentStatus: 'pending',
        expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
      });
      state.bookings.push(created);
      return json(201, created);
    }
    const applyPass = /^\/api\/v1\/bookings\/([^/]+)\/apply-pass$/.exec(path);
    if (applyPass && request.method() === 'POST') {
      const found = state.bookings.find((b) => b.id === applyPass[1]);
      if (!found) return json(404, { title: 'Not Found', status: 404 });
      Object.assign(found, { status: 'confirmed', paymentStatus: 'confirmed', expiresAt: null });
      state.passes[0].remainingSessions -= 1;
      return json(200, found);
    }
    if (path === '/api/v1/checkouts' && request.method() === 'POST') {
      state.checkouts.push(request.postDataJSON() as StudentState['checkouts'][number]);
      return json(202, {
        id: `co-${state.checkouts.length}`,
        status: 'pending',
        amountMinor: 1500,
        currency: 'EUR',
        refundStatus: null,
        refundReason: null,
        providerRedirectUrl: `https://pay.iris.test/checkout/co-${state.checkouts.length}`,
      });
    }
    if (path === '/api/v1/vouchers/validate') {
      if (!state.voucherAccepted) {
        return json(200, {
          accepted: false,
          rejectionReason: 'not_applicable',
          originalAmountMinor: 1500,
          discountAmountMinor: 0,
          totalAmountMinor: 1500,
          currency: 'EUR',
        });
      }
      return json(200, {
        accepted: true,
        rejectionReason: null,
        originalAmountMinor: 1500,
        discountAmountMinor: 300,
        totalAmountMinor: 1200,
        currency: 'EUR',
      });
    }
    const calendar = /^\/api\/v1\/bookings\/([^/]+)\/calendar\.ics$/.exec(path);
    if (calendar) {
      state.calendarRequests.push(calendar[1]);
      return route.fulfill({
        status: 200,
        contentType: 'text/calendar',
        body: 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n',
      });
    }
    const cancel = /^\/api\/v1\/bookings\/([^/]+)\/cancel$/.exec(path);
    if (cancel && request.method() === 'POST') {
      const found = state.bookings.find((b) => b.id === cancel[1]);
      if (!found) return json(404, { title: 'Not Found', status: 404 });
      state.cancelled.push(found.id);
      Object.assign(found, { status: 'cancelled', cancellationOutcome: 'refund_requested' });
      return json(200, found);
    }
    const one = /^\/api\/v1\/bookings\/([^/]+)$/.exec(path);
    if (one) {
      const found = state.bookings.find((b) => b.id === one[1]);
      return found ? json(200, found) : json(404, { title: 'Not Found', status: 404 });
    }
    return route.fallback();
  });
  // Live updates connect and stay quiet unless a test pushes an event.
  await page.routeWebSocket(/\/api\/v1\/events/, (socket) => {
    socket.onMessage(() => socket.send(JSON.stringify({ type: 'ready' })));
    state.push = (frame) => socket.send(JSON.stringify(frame));
  });
  return state;
}
