/** Leave the app for the sign-in start route: a full page navigation, on web only. */
export function navigateToStart(url: string): void {
  if (typeof window !== 'undefined') window.location.assign(url);
}

/** The address the person is on now (path and query), to come back to after re-verifying. */
export function currentPath(): string {
  if (typeof window === 'undefined') return '/';
  return `${window.location.pathname}${window.location.search}`;
}
