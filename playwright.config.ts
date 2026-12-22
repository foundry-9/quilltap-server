/**
 * The end-to-end harness (5.0 port, spec 2 §5.9; row A8). The guide for
 * writing a spec is `web/e2e/README.md`.
 *
 * The same spec files run against both UIs, one Playwright project each:
 *
 *   react          every `*.spec.ts` under web/e2e/, the server started with QUILLTAP_UI=react
 *   angular        the same files, QUILLTAP_UI=angular
 *   a11y-react     every `*.a11y.ts` under web/e2e/ (axe-core, WCAG 2.2 AA), on React
 *   a11y-angular   the same files, on Angular
 *
 * A spec counts as evidence for Angular only once it passes on React (§5.9),
 * so both run, always.
 *
 * Nothing here starts a server: each spec file gets its own instance from the
 * fixtures in `web/e2e/support/harness.ts` (a new data directory in the
 * system's temporary folder, the built server on a port the system picks, a
 * local provider stand-in). The tree must be built first:
 *
 *   npm run build        the server and the React pages
 *   npm run build:web    the Angular app
 *
 * One worker, files in order: specs run serially (§5.9). Each file's server
 * is its own, so the order of files does not matter; the tests of a file
 * share one, in the order written.
 */

import { defineConfig, devices } from '@playwright/test';

import type { HarnessOptions, HarnessWorkerOptions } from './web/e2e/support/harness';

const CI = Boolean(process.env.CI);

/**
 * Chromium is Playwright's own, installed by `npx playwright install chromium`.
 * `QUILLTAP_E2E_CHROMIUM` names another binary to launch in its place, for a
 * machine that has a Chromium but not the build this Playwright version asks for.
 */
const chromiumPath = process.env.QUILLTAP_E2E_CHROMIUM;

const browser = {
  ...devices['Desktop Chrome'],
  viewport: { width: 1280, height: 900 },
  ...(chromiumPath ? { launchOptions: { executablePath: chromiumPath } } : {}),
};

export default defineConfig<HarnessOptions, HarnessWorkerOptions>({
  testDir: 'web/e2e',
  outputDir: 'test-results/e2e',
  fullyParallel: false,
  workers: 1,
  // A retry would hide a spec that passes only sometimes.
  retries: 0,
  forbidOnly: CI,
  // Starting an instance (about five seconds) is inside a test's time.
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: CI
    ? [['list'], ['github'], ['html', { outputFolder: 'test-results/e2e-report', open: 'never' }]]
    : [['list']],
  use: {
    // A control that is not there fails its step in ten seconds, not at the end of the test's minute.
    actionTimeout: 10_000,
    navigationTimeout: 30_000,
    // What a failure leaves under test-results/e2e/: a screenshot always; a
    // trace in CI, where nobody was watching. Locally a trace is asked for:
    // `--trace on`.
    screenshot: 'only-on-failure',
    trace: CI ? 'retain-on-failure' : 'off',
    // Fixed, so a run does not depend on the machine's settings; a spec that needs another says so.
    locale: 'en-US',
    timezoneId: 'UTC',
    colorScheme: 'light',
  },
  projects: [
    { name: 'react', testMatch: '**/*.spec.ts', use: { ...browser, ui: 'react' } },
    { name: 'angular', testMatch: '**/*.spec.ts', use: { ...browser, ui: 'angular' } },
    { name: 'a11y-react', testMatch: '**/*.a11y.ts', use: { ...browser, ui: 'react' } },
    { name: 'a11y-angular', testMatch: '**/*.a11y.ts', use: { ...browser, ui: 'angular' } },
  ],
});
