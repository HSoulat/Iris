import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

/**
 * Fail on any WCAG 2.2 A/AA violation on the current page (FR-002, SC-005, SC-011). With
 * `include`, only that part is checked: a modal dialog, whose overlay would otherwise make axe
 * measure the contrast of the page behind it.
 */
export async function expectNoAxeViolations(page: Page, include?: string): Promise<void> {
  // The disabled « J'accepte » button fades with `transition-all`: let CSS transitions end, or
  // axe could measure its colour mid-fade.
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a instanceof CSSTransition)
        .map((a) => a.finished.catch(() => {})),
    ),
  );
  let builder = new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']);
  if (include) builder = builder.include(include);
  const results = await builder.analyze();
  const summary = results.violations.map((violation) => ({
    rule: violation.id,
    impact: violation.impact,
    targets: violation.nodes.map((node) => node.target.join(' ')).slice(0, 5),
  }));
  expect(summary).toEqual([]);
}
