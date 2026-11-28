/**
 * Where to go after sign-in (FR-015). Only same-origin paths are accepted: anything with a
 * scheme, a host (`//evil`), or backslashes falls back to the home page, so `returnTo` can
 * never become an open redirect.
 */
export function safeReturnTo(value: unknown, fallback = '/'): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512) return fallback;
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return fallback;
  if ([...value].some((char) => char.charCodeAt(0) < 0x20)) return fallback;
  return value;
}

/**
 * The address to come back to after sign-in: the path plus its query string (FR-015). The
 * router reports dynamic segments (`[classId]`) among the params too; those already sit in the
 * path, so any param whose value is a path segment is left out.
 */
export function returnToFor(
  pathname: string,
  params: Record<string, string | string[] | undefined>,
): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item === undefined || pathname.includes(`/${item}`)) continue;
      query.append(key, item);
    }
  }
  const text = query.toString();
  return text ? `${pathname}?${text}` : pathname;
}
