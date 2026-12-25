/**
 * The end-to-end harness's one import for a spec (5.0 port, spec 2 §5.9; row
 * A8). The guide is `web/e2e/README.md`.
 *
 *   import { expect, test } from '../support/harness';
 *
 * `test` is Playwright's, with:
 *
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
 */

import { relative } from 'node:path';

import { test as base, expect, type BrowserContext, type TestInfo } from '@playwright/test';

import { Instance, REPO_ROOT, type InstanceState } from './instance';
import type { ProviderStandIn } from './provider-stand-in';

export { expect };
export type { Instance, InstanceState };
export { OPERATOR_NAME, STAND_IN_PROVIDER, STAND_IN_PROVIDER_NAME } from './instance';
export { STAND_IN_MODELS } from './provider-stand-in';

/** What a spec file may set with `test.use`. */
export interface HarnessOptions {
  startAs: InstanceState;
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

  async for(file: string, state: InstanceState): Promise<Instance> {
    const reusable = this.current && this.current.file === file && this.current.state === state && state === 'ready';
    if (reusable && this.current) return this.current.instance;
    await this.stop();
    const instance = await Instance.start(state);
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

export const test = base.extend<HarnessOptions & HarnessFixtures, HarnessWorkerFixtures>({
  startAs: ['ready', { option: true }],

  keeper: [
    async ({}, provide) => {
      const keeper = new InstanceKeeper();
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
