import { defineConfig } from 'vitest/config';

/**
 * Vitest settings for `ng test` (the `runnerConfig` of the `test` target in
 * `angular.json`). The builder supplies the rest.
 *
 * The time allowed for one test is raised from Vitest's five seconds: a
 * spec's first test compiles its components, and with every spec file running
 * at once on a small CI machine a dialog spec that waits a frame for focus can
 * take longer than that without anything being wrong.
 */
export default defineConfig({
  test: {
    testTimeout: 20_000,
    // A frame is a timer in specs; the file says why.
    setupFiles: ['web/src/app/testing/frame-setup.ts'],
  },
});
