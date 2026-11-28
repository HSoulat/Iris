/**
 * The announcement banner's "closed" memory (feature 007, FR-085, research R6).
 *
 * Closing the banner writes the session cookie `iris_announcement_closed` (no `Expires`, so it
 * lasts until the browser session ends and is shared by every tab of the site). Its value is a
 * signature of what the visitor closed: a deterministic, non-cryptographic hash (FNV-1a, 32
 * bits, 8 hex digits) of a stable JSON of `{textFr, textEn, url, startsOn, endsOn}`. When the
 * owner publishes a change to any of them the signature differs and the banner shows again.
 * The hash is not a security control, only a change detector, and it holds no personal data.
 *
 * Where cookies are unavailable (native, or blocked by the browser) `rememberClosed` returns
 * false and the caller keeps the banner closed for the current page only.
 */
import type { Announcement } from '@iris/api-client';

export const ANNOUNCEMENT_COOKIE = 'iris_announcement_closed';

/** FNV-1a (32 bits) over the UTF-16 code units, as 8 lowercase hex digits. */
export function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/** The value stored in the cookie for this announcement. */
export function announcementSignature(announcement: Announcement): string {
  return fnv1a(
    JSON.stringify({
      textFr: announcement.text.fr,
      textEn: announcement.text.en ?? null,
      url: announcement.url ?? null,
      startsOn: announcement.startsOn ?? null,
      endsOn: announcement.endsOn ?? null,
    }),
  );
}

function cookieJar(): { cookie: string } | null {
  const doc = (globalThis as { document?: { cookie?: string } }).document;
  return doc && typeof doc.cookie === 'string' ? (doc as { cookie: string }) : null;
}

function readCookie(): string | null {
  const jar = cookieJar();
  if (!jar) return null;
  for (const part of jar.cookie.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === ANNOUNCEMENT_COOKIE) return rest.join('=');
  }
  return null;
}

/** Whether the visitor already closed exactly this announcement in this browser session. */
export function isClosed(signature: string): boolean {
  return readCookie() === signature;
}

/** Remembers the closing; false when the browser kept no cookie (close for this page only). */
export function rememberClosed(signature: string): boolean {
  const jar = cookieJar();
  if (!jar) return false;
  const secure =
    (globalThis as { location?: { protocol?: string } }).location?.protocol === 'https:'
      ? '; Secure'
      : '';
  jar.cookie = `${ANNOUNCEMENT_COOKIE}=${signature}; Path=/; SameSite=Lax${secure}`;
  return readCookie() === signature;
}

/** Today's date in the studio time zone as `YYYY-MM-DD`, for comparing with the dates. */
export function studioToday(timeZone: string, now: number = Date.now()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(now));
  const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return `${pick('year')}-${pick('month')}-${pick('day')}`;
}

/** Whether `today` falls between the (inclusive, optional) start and end dates. */
export function isWithinDates(announcement: Announcement, today: string): boolean {
  if (announcement.startsOn && today < announcement.startsOn) return false;
  if (announcement.endsOn && today > announcement.endsOn) return false;
  return true;
}
