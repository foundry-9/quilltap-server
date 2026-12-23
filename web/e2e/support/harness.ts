/**
 * The end-to-end harness's one import for a spec (5.0 port, spec 2 §5.9; row
 * A8). The guide is `web/e2e/README.md`.
 *
 *   import { expect, test } from '../support/harness';
 *
 * `test` is Playwright's, with:
 *
 *   ui         'react' or 'angular': the UI this project's server draws.
 *   startAs    an option: `test.use({ startAs: 'new' })`. What the instance is
 *              when the test begins: 'ready' (the default: first run done
 *              through the API) or 'new' (nothing set up).
 *   instance   the Quilltap instance under test: its address, its passphrase,
 *              `api()`, `lock()`, `unlock()`, `outside`.
 *   provider   the instance's provider stand-in: `reply`, `painting`,
 *              `requests`, `chatRequests`, `imageRequests`, `baseUrl`, `models`.
 *   page       Playwright's page, whose relative addresses go to the instance.
 *
 * An instance is a new data directory and a server of its own. The tests of
 * one file share a 'ready' instance, in the order written; a 'new' instance
 * is started for each test, since the first test to use one ends its being
 * new. No two files ever share one.
 *
 * A test fails when its server tried to reach anything outside this machine
 * (`egress.ts`), whatever else it found.
 *
 * Three declarations, each a line a search finds:
 *
 *   notPortedYet(lane, what)                  the Angular app does not have this surface yet
 *   notPortedYetStep(ui, lane, what, step)    one step of a flow that only React has yet
 *   recordedDifference(reason)                the React app cannot pass this, by a recorded difference
 */

import { relative } from 'node:path';

import { test as base, expect, type BrowserContext, type TestInfo } from '@playwright/test';

import { Instance, REPO_ROOT, type InstanceState, type Ui } from './instance';
import type { ProviderStandIn } from './provider-stand-in';

export { expect };
export type { Instance, InstanceState, Ui };
export { OPERATOR_NAME, STAND_IN_PROVIDER, STAND_IN_PROVIDER_NAME } from './instance';
export { STAND_IN_MODELS } from './provider-stand-in';

/** What a spec file may set with `test.use`. */
export interface HarnessOptions {
  startAs: InstanceState;
}

/** What a project sets in `playwright.config.ts`. */
export interface HarnessWorkerOptions {
  ui: Ui;
}

interface HarnessFixtures {
  instance: Instance;
  provider: ProviderStandIn;
  /** Runs for every test: no request leaves the machine, an attempt by the server fails the test, and a failure keeps what the browser and the server said. */
  watch: void;
}

interface HarnessWorkerFixtures {
  /** The instance the worker has running, and the spec file it belongs to. */
  keeper: InstanceKeeper;
}

/** One running instance at a time, replaced when the spec file or the wanted state changes. */
class InstanceKeeper {
  private current: { file: string; state: InstanceState; instance: Instance } | null = null;

  constructor(private readonly ui: Ui) {}

  async for(file: string, state: InstanceState): Promise<Instance> {
    const reusable = this.current && this.current.file === file && this.current.state === state && state === 'ready';
    if (reusable && this.current) return this.current.instance;
    await this.stop();
    const instance = await Instance.start(this.ui, state);
    this.current = { file, state, instance };
    return instance;
  }

  async stop(): Promise<void> {
    const running = this.current;
    this.current = null;
    if (!running) return;
    await running.instance.stop();
    // What it tried after its last test's check. That test is over, so this fails the next one, or the run; the message says whose it is.
    const problem = running.instance.outside.problem();
    if (problem) throw new Error(`After the last test of ${relative(REPO_ROOT, running.file)}: ${problem}`);
  }
}

/** Whether an address is the instance's own, or one the browser makes for itself. */
function staysOnTheMachine(url: URL, instance: Instance): boolean {
  if (url.protocol === 'data:' || url.protocol === 'blob:' || url.protocol === 'about:') return true;
  return url.origin === new URL(instance.baseUrl).origin;
}

/** Refuse every request that would leave the instance, and note what the page said, for a failure report. */
async function watchContext(context: BrowserContext, instance: Instance, notes: string[]): Promise<void> {
  await context.route(
    (url) => !staysOnTheMachine(url, instance),
    (route) => {
      notes.push(`refused (no network in a spec): ${route.request().method()} ${route.request().url()}`);
      return route.abort('blockedbyclient');
    },
  );
  // A spec that waits for a file chooser and then asks for one can lose the race: Playwright takes the chooser over only
  // once it is listening, and until then a headless browser cancels it at once. So it listens from the start.
  context.on('page', (page) => page.on('filechooser', () => {}));
  context.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') notes.push(`console ${message.type()}: ${message.text()}`);
  });
  context.on('weberror', (webError) => notes.push(`uncaught: ${webError.error().stack ?? webError.error().message}`));
}

async function attachOnFailure(testInfo: TestInfo, instance: Instance, notes: string[], problem: string | null): Promise<void> {
  if (testInfo.status === testInfo.expectedStatus && !problem) return;
  await testInfo.attach('browser-console.txt', { body: notes.join('\n') || '(nothing)', contentType: 'text/plain' });
  await testInfo.attach('server-output.txt', { body: instance.serverOutput() || '(nothing)', contentType: 'text/plain' });
}

// Playwright calls a fixture's second argument `use`; it is named `provide` here because the React hooks lint rule reads
// any call of `use(…)` as the React hook.

export const test = base.extend<HarnessOptions & HarnessFixtures, HarnessWorkerOptions & HarnessWorkerFixtures>({
  // Each project sets its own in playwright.config.ts.
  ui: ['angular', { option: true, scope: 'worker' }],
  startAs: ['ready', { option: true }],

  keeper: [
    async ({ ui }, provide) => {
      const keeper = new InstanceKeeper(ui);
      await provide(keeper);
      await keeper.stop();
    },
    { scope: 'worker' },
  ],

  instance: async ({ keeper, startAs }, provide, testInfo) => {
    const instance = await keeper.for(testInfo.file, startAs);
    // Tests of a file share a ready instance; each begins with the stand-in as it started.
    instance.provider.reset();
    await provide(instance);
  },

  provider: async ({ instance }, provide) => {
    await provide(instance.provider);
  },

  baseURL: async ({ instance }, provide) => {
    await provide(instance.baseUrl);
  },

  watch: [
    async ({ context, instance }, provide, testInfo) => {
      const notes: string[] = [];
      await watchContext(context, instance, notes);
      await provide();
      // A test that is expected to fail would hide this one; the next check, or the instance's stop, has it.
      const problem = testInfo.expectedStatus === 'passed' ? instance.outside.problem() : null;
      await attachOnFailure(testInfo, instance, notes, problem);
      if (problem) throw new Error(problem);
    },
    { auto: true },
  ],
});

/**
 * Declare that the tests of this file (or of the `test.describe` this is
 * called in) cannot pass on the Angular app yet, because the lane named has
 * not ported the surface. They still run there, and must fail: when the
 * surface arrives they pass, Playwright reports "expected to fail, but
 * passed", and the declaration has to go. On React they run as usual.
 *
 * `lane` is the row that will port it (`L7`); `what` names the surface.
 * Find them all with `grep -rn "notPortedYet" web/e2e`.
 */
export function notPortedYet(lane: string, what: string): void {
  test.fail(({ ui }) => ui === 'angular', `not ported yet (${lane}): ${what}`);
}

/**
 * One step of a flow that only the React app has, because the Angular app
 * draws a shorter form of the same screen until the lane named ports it: the
 * step runs on React and is left out on Angular. Use it for a step the flow
 * cannot do without (a wizard's Next), so that when the lane's port arrives
 * the spec fails on Angular for want of the step, and the declaration has to
 * go. A whole test that cannot pass is `notPortedYet`, not this.
 *
 * Found by the same search: `grep -rn "notPortedYet" web/e2e`.
 */
export async function notPortedYetStep(ui: Ui, lane: string, what: string, step: () => Promise<unknown>): Promise<void> {
  if (ui === 'angular') return;
  await test.step(`${what} (React only until ${lane})`, step);
}

/**
 * Declare that the tests of this file (or of the `test.describe` this is
 * called in) test a recorded difference: something the Angular app does and
 * the React app, by a decision written down, does not. They are skipped on
 * React and are no evidence of parity (spec 2 §5.9).
 *
 * `reason` names where the difference is recorded (a line of the lane's
 * `web/port/<lane>/divergences.md`, or the spec section that rules it).
 * Find them all with `grep -rn "recordedDifference(" web/e2e`.
 */
export function recordedDifference(reason: string): void {
  test.skip(({ ui }) => ui === 'react', `recorded difference: ${reason}`);
}
