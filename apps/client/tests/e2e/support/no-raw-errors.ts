import { expect, type Page } from '@playwright/test';

/** Technical codes or messages that must never reach a person (FR-004, SC-008). */
export const RAW_ERROR = /\b(4\d\d|5\d\d)\b|Error:|Exception|undefined|null/;

export async function expectNoRawErrors(page: Page): Promise<void> {
  const text = await page.locator('body').innerText();
  expect(text).not.toMatch(RAW_ERROR);
}
