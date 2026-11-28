import { test } from '@playwright/test';

export const THEMES = ['light', 'dark'] as const;
export type Theme = (typeof THEMES)[number];

/**
 * Declare the same tests once per device colour scheme (FR-040, SC-011, SC-012): every
 * journey and accessibility check runs in light and dark on each of the five projects.
 */
export function inBothThemes(title: string, body: (theme: Theme) => void): void {
  for (const theme of THEMES) {
    test.describe(`${title} [${theme}]`, () => {
      test.use({ colorScheme: theme });
      body(theme);
    });
  }
}
