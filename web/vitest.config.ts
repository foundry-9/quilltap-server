import { defineConfig } from 'vitest/config';

/**
 * Vitest settings for `ng test` (the `runnerConfig` of the `test` target in
 * `angular.json`). The builder supplies the rest.
 *
 * That target also sets `isolate`, so each spec file gets its own globals and
 * its own copy of every module. The builder's default shares them between the
 * files a worker runs, and with it a whole spec file would sometimes hang:
 * every test in it waiting on a frame or on the app to settle, a different
 * file on each run.
 *
 * The time allowed for one test is raised from Vitest's five seconds: with
 * isolation, a file's first test also pays for starting Angular.
 */
export default defineConfig({
  test: {
    testTimeout: 20_000,
  },
});
