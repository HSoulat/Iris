import { defineConfig, devices } from '@playwright/test';

// Set PLAYWRIGHT_BASE_URL to test a deployed build instead of starting the Expo dev server.
const deployedBaseUrl = process.env.PLAYWRIGHT_BASE_URL;
// Set PLAYWRIGHT_WEB_SERVER_COMMAND to serve something else on port 8081 than the Expo dev
// server, such as the production web image in CI. The dev server's bundle needs `eval`, which
// the production CSP checks reject, so those specs only pass against a production export.
const webServerCommand =
  process.env.PLAYWRIGHT_WEB_SERVER_COMMAND ??
  'EXPO_PUBLIC_API_BASE_URL=http://localhost:8000 pnpm --filter @iris/client start:web -- --port 8081 --host localhost';

// Five projects for local and deployed runs; CI runs desktop-chromium only (spec 002
// research §27, amended 2026-11-05). Each test runs in both themes through `inBothThemes` in tests/e2e/support.
export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: 'list',
  use: {
    baseURL: deployedBaseUrl ?? 'http://localhost:8081',
    // Test clusters use a throwaway CA that the browser does not trust.
    ignoreHTTPSErrors: Boolean(process.env.PLAYWRIGHT_IGNORE_HTTPS_ERRORS),
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'desktop-chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'desktop-firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'desktop-webkit', use: { ...devices['Desktop Safari'] } },
    { name: 'mobile-chromium', use: { ...devices['Pixel 7'] } },
    { name: 'mobile-webkit', use: { ...devices['iPhone 14'] } },
  ],
  webServer: deployedBaseUrl
    ? undefined
    : {
        command: webServerCommand,
        url: 'http://localhost:8081',
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
      },
});
