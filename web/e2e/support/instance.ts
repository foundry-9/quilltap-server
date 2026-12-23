/**
 * One Quilltap instance for the end-to-end harness: a new data directory in
 * the system's temporary folder, the built server started on it the way
 * `npm run start` starts it (`node dist/server/main.mjs`, production), on a
 * port the system picks, bound to the loopback address, with its own provider
 * stand-in. Never a real instance: the server is told its data directory and
 * its home, and both are inside the temporary folder, which is removed when
 * the instance stops. Nothing the server sends leaves the machine
 * (`egress.ts`): `outside` is what it tried.
 *
 * The UI is fixed when the server starts (`QUILLTAP_UI`), so an instance is
 * for one UI.
 *
 * `state` is what the spec file asked for:
 *   - `new`:   nothing is set up. The app will show first run.
 *   - `ready`: first run is done through the API, as §5.9 of the Angular spec
 *              has it: an encryption key under a passphrase made up for this
 *              instance, the operator's character, and a default connection
 *              profile that points at the stand-in.
 *
 * Node built-ins only.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { OutsideWatch } from './egress';
import { ProviderStandIn } from './provider-stand-in';

export type Ui = 'react' | 'angular';
export type InstanceState = 'new' | 'ready';

// Playwright loads these files as CommonJS (the root package.json sets no module type), so `__dirname` is there.
export const REPO_ROOT = resolve(__dirname, '..', '..', '..');

/** The provider the stand-in is reached through, as `/api/v1/providers` names it. */
export const STAND_IN_PROVIDER = 'OPENAI_COMPATIBLE';
/** Its name on screen. */
export const STAND_IN_PROVIDER_NAME = 'OpenAI-Compatible';

/** The operator of a `ready` instance: a made-up name, the same in every run so a spec can look for it. */
export const OPERATOR_NAME = 'Ottoline Marsh';

/** A first start creates the databases; a CI runner is slower than a desk. */
const START_TIMEOUT_MS = 120_000;
const REQUEST_TIMEOUT_MS = 30_000;
/** The server's own drain window is five seconds; a clean stop is well inside this. */
const STOP_TIMEOUT_MS = 20_000;
const POLL_MS = 100;

/** What each UI needs built before its server can start, and the command that builds it. */
const BUILT: Record<Ui, Array<{ file: string; command: string }>> = {
  react: [
    { file: 'dist/server/main.mjs', command: 'npm run build' },
    { file: '.next/BUILD_ID', command: 'npm run build' },
  ],
  angular: [
    { file: 'dist/server/main.mjs', command: 'npm run build:server' },
    { file: 'dist/web/index.html', command: 'npm run build:web' },
  ],
};

/** Stop with the command to run when the tree is not built for `ui`. */
export function requireBuilt(ui: Ui): void {
  for (const { file, command } of BUILT[ui]) {
    if (!existsSync(join(REPO_ROOT, file))) {
      throw new Error(`The end-to-end harness runs the built server, and ${file} is missing. Run \`${command}\` first.`);
    }
  }
}

function freePort(): Promise<number> {
  return new Promise((done, failed) => {
    const probe = createServer();
    probe.once('error', failed);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      probe.close(() => done(port));
    });
  });
}

export interface ApiAnswer<T = unknown> {
  status: number;
  /** The parsed body, or null when it was not JSON. */
  json: T | null;
  text: string;
}

export interface ApiOptions {
  method?: string;
  body?: unknown;
  /** The status the answer must have; any other throws, with the body. Default: any 2xx. */
  expect?: number;
}

export class Instance {
  private exit: { code: number | null; signal: NodeJS.Signals | null } | null = null;
  private output = '';

  private constructor(
    readonly ui: Ui,
    readonly state: InstanceState,
    /** `http://127.0.0.1:<port>`: the address the browser and `api()` use. */
    readonly baseUrl: string,
    /** The temporary folder that holds everything of this instance. */
    private readonly work: string,
    /** The instance's data directory (`data/`, `files/`, `logs/` are inside it). */
    readonly dataDir: string,
    /** The passphrase of a `ready` instance, made up for it. Empty for a `new` one. */
    readonly passphrase: string,
    /** The provider stand-in this instance's connection profile points at. */
    readonly provider: ProviderStandIn,
    /** What the server tried to reach outside this machine; all of it was refused. */
    readonly outside: OutsideWatch,
    private readonly child: ChildProcess,
  ) {
    for (const stream of [child.stdout, child.stderr]) {
      stream?.setEncoding('utf8');
      stream?.on('data', (text: string) => {
        this.output = (this.output + text).slice(-200_000);
      });
    }
    child.once('exit', (code, signal) => {
      this.exit = { code, signal };
    });
  }

  /** Start a server for `ui` on a new data directory and bring it to `state`. */
  static async start(ui: Ui, state: InstanceState): Promise<Instance> {
    requireBuilt(ui);
    const work = realpathSync(mkdtempSync(join(tmpdir(), 'quilltap-e2e-')));
    const dataDir = join(work, 'data');
    for (const dir of ['home', 'tmp', 'data']) mkdirSync(join(work, dir));

    const provider = await ProviderStandIn.start();
    const outside = await OutsideWatch.start(work);
    const port = await freePort();
    // Nothing of this shell's settings reaches the server: an encryption key in
    // the environment (CI sets one for the unit suites) would change what a new
    // instance asks for. Its own process group, so the job child stops with it.
    const child = spawn(process.execPath, [join(REPO_ROOT, 'dist', 'server', 'main.mjs')], {
      cwd: REPO_ROOT,
      env: {
        PATH: process.env.PATH,
        LANG: process.env.LANG ?? 'C.UTF-8',
        HOME: join(work, 'home'),
        TMPDIR: join(work, 'tmp'),
        NODE_ENV: 'production',
        PORT: String(port),
        QUILLTAP_HOST: '127.0.0.1',
        QUILLTAP_DATA_DIR: dataDir,
        QUILLTAP_UI: ui,
        // The "OpenAI" provider, whose profiles have no address to set, sends
        // everything to the stand-in: its plugin reads this. Its key is made up.
        OPENAI_BASE_URL: provider.baseUrl,
        ...outside.env,
      },
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const passphrase = state === 'ready' ? randomBytes(18).toString('base64url') : '';
    const instance = new Instance(ui, state, `http://127.0.0.1:${port}`, work, dataDir, passphrase, provider, outside, child);
    try {
      await instance.until('/api/health to answer', async () => (await instance.api('/api/health', { expect: 0 })).status !== 0, START_TIMEOUT_MS);
      if (!outside.guarded.includes('main.mjs')) throw new Error('The server is running without the block on outside connections (web/e2e/support/egress.ts).');
      if (state === 'ready') await instance.completeFirstRun();
      else await instance.startupFinished();
    } catch (error) {
      await instance.stop();
      throw error;
    }
    return instance;
  }

  /**
   * A request to this instance's API from the harness, outside the browser.
   * `body` goes as JSON. Use it to arrange what a spec needs and to check what
   * a spec did; what the spec is about goes through the page.
   */
  async api<T = unknown>(path: string, { method = 'GET', body, expect }: ApiOptions = {}): Promise<ApiAnswer<T>> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        method,
        redirect: 'manual',
        // Each on its own connection. The server drops an idle one after five
        // seconds, and a request sent on it at that moment is reset (ECONNRESET).
        headers: { Connection: 'close', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      // Only the start's first probe passes 0: "not answering yet" is an answer there.
      if (expect === 0) return { status: 0, json: null, text: String(error) };
      throw error;
    }
    const text = await response.text();
    let json: T | null = null;
    try {
      json = JSON.parse(text) as T;
    } catch {
      json = null;
    }
    const ok = expect === undefined ? response.ok : expect === 0 || response.status === expect;
    if (!ok) {
      throw new Error(`${method} ${path} answered ${response.status}${expect ? `, not ${expect}` : ''}: ${text.slice(0, 400)}`);
    }
    return { status: response.status, json, text };
  }

  /**
   * Lock the instance, as the auto-lock does: the next page load asks for the
   * passphrase. Nothing happens when it is locked already, so a spec may start
   * with this whatever the test before it left.
   */
  async lock(): Promise<void> {
    if (await this.isLocked()) return;
    await this.api('/api/v1/system/unlock?action=lock', { method: 'POST', body: {} });
    await this.until('the instance to be locked', () => this.isLocked());
  }

  /** Whether the instance is waiting for its passphrase. */
  async isLocked(): Promise<boolean> {
    const { json } = await this.api<{ state: string }>('/api/v1/system/unlock');
    return json?.state === 'needs-passphrase';
  }

  /** Unlock it through the API, for a spec that is not about unlocking. Nothing happens when it is open. */
  async unlock(): Promise<void> {
    if (!(await this.isLocked())) return;
    await this.api('/api/v1/system/unlock?action=unlock', { method: 'POST', body: { passphrase: this.passphrase } });
    await this.startupFinished();
  }

  /** The end of what the server printed (its log goes to stdout in production), for a failure report. */
  serverOutput(): string {
    return this.redact(this.output);
  }

  /** Stop the server and the stand-in and remove the temporary folder. Safe to call twice. */
  async stop(): Promise<void> {
    if (this.exit === null && this.child.pid !== undefined) {
      this.child.kill('SIGTERM');
      const deadline = Date.now() + STOP_TIMEOUT_MS;
      while (this.exit === null && Date.now() < deadline) await sleep(POLL_MS);
      if (this.exit === null) {
        try {
          process.kill(-this.child.pid, 'SIGKILL');
        } catch {
          // Already gone.
        }
      }
    }
    await this.provider.stop();
    await this.outside.stop();
    rmSync(this.work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }

  private redact(text: string): string {
    return this.passphrase ? text.replaceAll(this.passphrase, '[passphrase]') : text;
  }

  /** Try `probe` until it is true, the server exits, or time runs out. */
  private async until(what: string, probe: () => Promise<boolean>, timeoutMs = REQUEST_TIMEOUT_MS): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    let last = '';
    for (;;) {
      if (this.exit) {
        throw new Error(`The server exited (${JSON.stringify(this.exit)}) while waiting for ${what}.\n${this.serverOutput().slice(-4000)}`);
      }
      try {
        if (await probe()) return;
      } catch (error) {
        last = ` (last: ${error instanceof Error ? error.message : String(error)})`;
      }
      if (Date.now() > deadline) {
        throw new Error(`Timed out after ${timeoutMs / 1000} s waiting for ${what}${last}.\n${this.serverOutput().slice(-4000)}`);
      }
      await sleep(POLL_MS);
    }
  }

  private async startupFinished(): Promise<void> {
    await this.until(
      'start-up to finish',
      async () => {
        const { json } = await this.api<{ isReady?: boolean; phase?: string; errorMessage?: string }>('/api/v1/system/startup-status', { expect: 0 });
        if (json?.errorMessage) throw new Error(json.errorMessage);
        return json?.isReady === true && json.phase === 'complete';
      },
      START_TIMEOUT_MS,
    );
  }

  /** First run, through the API: the key, the operator's character, and a default profile at the stand-in. */
  private async completeFirstRun(): Promise<void> {
    await this.startupFinished();
    await this.api('/api/v1/system/unlock?action=setup', { method: 'POST', body: { passphrase: this.passphrase } });
    await this.startupFinished();
    await this.api('/api/v1/characters', {
      method: 'POST',
      body: {
        name: OPERATOR_NAME,
        description: 'The operator of an end-to-end test instance.',
        personality: 'Patient, exact, and fond of a clean run.',
        controlledBy: 'user',
      },
    });
    await this.api('/api/v1/user/profile', { method: 'PUT', body: { name: OPERATOR_NAME } });
    await this.api('/api/v1/connection-profiles', {
      method: 'POST',
      body: {
        name: `${STAND_IN_PROVIDER_NAME} - ${this.provider.models[0]}`,
        provider: STAND_IN_PROVIDER,
        apiKeyId: null,
        baseUrl: this.provider.baseUrl,
        modelName: this.provider.models[0],
        isDefault: true,
      },
    });
  }
}
