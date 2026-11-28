import type { Page } from '@playwright/test';

const PREFIX = 'class-row-book-';

/**
 * Ids of the classes on the schedule's current day, read from the rows' booking actions.
 * A row's booking action opens the booking pop-up (feature 010) and is no longer a link, so the
 * id comes from its test id. Waits up to `timeout` ms for the first row; returns [] when none.
 */
export async function scheduleClassIds(page: Page, timeout = 10_000): Promise<string[]> {
  const buttons = page.locator(`[data-testid^="${PREFIX}"]`);
  try {
    await buttons.first().waitFor({ state: 'attached', timeout });
  } catch {
    return [];
  }
  const ids = await buttons.evaluateAll(
    (nodes, prefix) =>
      nodes.map((node) => (node.getAttribute('data-testid') ?? '').slice(prefix.length)),
    PREFIX,
  );
  return [...new Set(ids)].filter(Boolean);
}

/** Studio (Paris) calendar date `offset` days from today, as YYYY-MM-DD. */
export function parisDate(offset: number): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(
    new Date(Date.now() + offset * 86_400_000),
  );
}

/** Monday of the week holding `date` (YYYY-MM-DD). */
export function mondayOf(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}
