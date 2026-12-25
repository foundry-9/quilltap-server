/**
 * `npm run dev`: runs the development server (`server/dev.mts`) in a child
 * process and restarts it when, and only when, one of the files
 * `server/dev-restart.ts` lists changes on disk
 * (docs/developer/features/v5-0-server.md §5.7, the contract's point 4).
 *
 * - The development server is `node server/dev.mts` (plain Node: see that
 *   file for why tsx must not be loaded there), in the same working directory
 *   and environment. It does all the serving; this process
 *   only watches and waits.
 * - **A restart** stops the server with SIGTERM, which runs its ordinary
 *   graceful shutdown (in-flight requests and jobs drain, the databases close,
 *   the instance lock is released), waits for it to exit, then starts it
 *   again. A file counts as changed only when its contents differ, so an
 *   editor that saves the same bytes restarts nothing.
 * - **Stopping**: Ctrl-C reaches both processes; SIGINT or SIGTERM sent to
 *   this one alone is passed on. Closing the terminal sends SIGHUP to both
 *   processes too; it is passed on as SIGTERM besides. Either way this process exits with the server's exit code
 *   once it has gone. A stop that arrives while a restart is draining the old
 *   server ends there: no new server is started (`decideOnServerExit`).
 * - **A server that exits on its own** ends `npm run dev` with its code,
 *   unless it failed within a few seconds of a restart (a change that does
 *   not start): then this process waits for the next change to a listed file
 *   and tries again. A change to any other file does not wake it.
 * - **The Angular dev server** (`ng serve`, `server/dev-angular.ts`) is this
 *   process's other child. It is started once,
 *   before the first server, and keeps running while the server restarts; it
 *   stops when `npm run dev` ends, however that comes about. When something
 *   already answers at its address, that is used and none is started. Its
 *   output is printed with `[ng]` in front of each line. When this Node is too
 *   old for the Angular CLI none is started, and the terminal and the pages
 *   say which Node is needed. If it exits by itself
 *   the server goes on, and its pages say so.
 *
 * This process loads nothing from `lib/` but the pure `process/withheld-env.ts`:
 * what it imports is the copy it keeps for its whole life. A change to this file itself, to `server/dev-restart.ts`,
 * `server/dev-angular.ts` or `server/ng-dev-url.ts`, or to `angular.json`, needs
 * a manual restart.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { loadEnvConfig } from '@next/env';

import { isAnswering, nodeProblem, ngLineForTerminal, planAngularDev, startAngularDevServer, type AngularDevServer } from './dev-angular';
import { DEV_RESTART_FILES, decideOnServerExit } from './dev-restart';
import { NG_DEV_PID_VARIABLE, NG_DEV_PROBLEM_VARIABLE, quilltapDevUrl } from './ng-dev-url';

const ROOT = process.cwd();
const DEV_ENTRY = path.join(ROOT, 'server', 'dev.mts');

/** How long to gather filesystem events before comparing contents. */
const CHANGE_DEBOUNCE_MS = 150;

function say(message: string): void {
  console.log(`[quilltap dev] ${message}`);
}

function digest(rel: string): string | null {
  try {
    return createHash('sha256').update(fs.readFileSync(path.join(ROOT, rel))).digest('hex');
  } catch {
    return null;
  }
}

const digests = new Map<string, string | null>(DEV_RESTART_FILES.map((rel) => [rel, digest(rel)]));

let server: ChildProcess | null = null;
let angular: AngularDevServer | null = null;
/** Why the Angular dev server could not be started, for the server to show on its pages. */
let angularProblem: string | null = null;
let startedAt = 0;
let restartedAt = 0;
let restarting = false;
let stopping = false;

/**
 * The environment as the server will have it: this one with the `.env*` files
 * the server loads (`server/load-env.ts`, the same loader and mode). This
 * process's own environment is put back as it was, because the server inherits
 * it and has to read the files itself, afresh at each restart.
 */
function serverEnvironment(): Record<string, string | undefined> {
  const own = { ...process.env };
  try {
    loadEnvConfig(ROOT, process.env.NODE_ENV !== 'production', { info: () => undefined, error: () => undefined });
    return { ...process.env };
  } finally {
    for (const name of Object.keys(process.env)) if (!(name in own)) delete process.env[name];
    Object.assign(process.env, own);
  }
}

/** The Node versions the installed Angular CLI accepts, from its `package.json`; undefined when it cannot be read. */
function angularCliNodeRange(): string | undefined {
  try {
    const manifest = fs.readFileSync(path.join(ROOT, 'node_modules', '@angular', 'cli', 'package.json'), 'utf8');
    return (JSON.parse(manifest) as { engines?: { node?: string } }).engines?.node;
  } catch {
    return undefined;
  }
}

/** Starts `ng serve` when nothing answers at its address yet. */
async function startAngular(): Promise<void> {
  // Read once: the `.env*` loader hands its files over on its first call only.
  const environment = serverEnvironment();
  const plan = planAngularDev(environment);
  if (plan.kind === 'none') return;
  if (plan.kind === 'elsewhere') {
    say(`Using the Angular dev server at ${plan.url.origin} (QUILLTAP_NG_DEV_URL); not starting one`);
    return;
  }
  if (await isAnswering(plan.url)) {
    say(`Something already answers at ${plan.url.origin}; using it as the Angular dev server. If that is not what you want, stop it or set QUILLTAP_NG_DEV_URL to a free port`);
    return;
  }
  angularProblem = nodeProblem(angularCliNodeRange());
  if (angularProblem) {
    say(`${angularProblem} Until then the API answers and no page loads`);
    return;
  }
  if (stopping) return;
  const quilltap = quilltapDevUrl(environment.PORT);
  say(`Open Quilltap at ${quilltap}. Starting the Angular dev server beside it (port ${plan.url.port}; its output is marked [ng]); that port serves no API, so do not open it`);
  const colour = process.stdout.isTTY && !process.env.NO_COLOR ? { FORCE_COLOR: '1' } : {};
  angular = startAngularDevServer({
    cwd: ROOT,
    env: { ...process.env, ...colour },
    ngArgs: plan.ngArgs,
    onLine: (line) => console.log(`[ng] ${ngLineForTerminal(line, plan.url, quilltap)}`),
    onUnexpectedExit: (how) => {
      say(`The Angular dev server exited (${how}). The API still answers, but no page will load until you stop \`npm run dev\` and start it again`);
    },
  });
}

/** Ends this process with `code`, once the Angular dev server has gone. */
function finish(code: number): void {
  stopping = true;
  void (angular?.stop() ?? Promise.resolve()).then(() => process.exit(code));
}

function startServer(): void {
  startedAt = Date.now();
  const child = spawn(process.execPath, [DEV_ENTRY], {
    cwd: ROOT,
    env: { ...process.env, [NG_DEV_PID_VARIABLE]: angular?.pid?.toString(), [NG_DEV_PROBLEM_VARIABLE]: angularProblem ?? undefined },
    stdio: 'inherit',
  });
  server = child;
  child.on('exit', (code, signal) => {
    if (server === child) server = null;
    const exitCode = code ?? (signal ? 1 : 0);
    const decision = decideOnServerExit({ stopping, restarting, exitCode, restartedAt, startedAt, now: Date.now() });
    restarting = false;
    if (decision === 'start-again') {
      restartedAt = Date.now();
      say('Starting the server again');
      startServer();
      return;
    }
    if (decision === 'wait-for-change') {
      say(`The server exited (${signal ?? `code ${code}`}) just after a restart; waiting for the next change to ${DEV_RESTART_FILES.join(', ')}`);
      return;
    }
    finish(exitCode);
  });
}

function restartFor(changed: string[]): void {
  if (stopping) return;
  say(`${changed.join(', ')} changed; restarting the server`);
  if (!server) {
    restartedAt = Date.now();
    startServer();
    return;
  }
  if (restarting) return;
  restarting = true;
  server.kill('SIGTERM');
}

let pendingCheck: NodeJS.Timeout | null = null;

function checkForChanges(): void {
  pendingCheck = null;
  const changed: string[] = [];
  for (const rel of DEV_RESTART_FILES) {
    const now = digest(rel);
    if (now !== digests.get(rel)) {
      digests.set(rel, now);
      changed.push(rel);
    }
  }
  if (changed.length > 0 && !stopping) restartFor(changed);
}

function watchRestartFiles(): void {
  const byDir = new Map<string, Set<string>>();
  for (const rel of DEV_RESTART_FILES) {
    const dir = path.dirname(rel);
    const names = byDir.get(dir) ?? new Set<string>();
    names.add(path.basename(rel));
    byDir.set(dir, names);
  }
  // A directory, not the files: an editor that saves by renaming a new file
  // over the old one would end a watch on the file itself.
  for (const [dir, names] of byDir) {
    fs.watch(path.join(ROOT, dir), { persistent: true }, (_event, name) => {
      if (name !== null && !names.has(name.toString())) return;
      if (pendingCheck) clearTimeout(pendingCheck);
      pendingCheck = setTimeout(checkForChanges, CHANGE_DEBOUNCE_MS);
    });
  }
}

function passOn(signal: NodeJS.Signals): void {
  stopping = true;
  if (!server) {
    finish(0);
    return;
  }
  void angular?.stop();
  // Ctrl-C has reached the server too; a second SIGINT inside the lifecycle's
  // repeat window counts as the same stop (lib/process-lifecycle.ts).
  server.kill(signal);
}

process.on('SIGINT', () => passOn('SIGINT'));
process.on('SIGTERM', () => passOn('SIGTERM'));
// The terminal closed. The server is in the same process group, so it has had
// this SIGHUP itself and is already shutting down gracefully; the SIGTERM is
// for a SIGHUP sent to this process alone. The server takes the two for one
// stop (`shutDownGracefully`, lib/process-lifecycle.ts). What this handler is
// for is to stay: without it this process would die at once and leave the
// server to finish with nobody waiting for it.
process.on('SIGHUP', () => passOn('SIGTERM'));

// Whatever ends this process, an error of its own included, `ng serve` goes too.
process.on('exit', () => angular?.kill());

async function main(): Promise<void> {
  await startAngular();
  if (stopping) return;
  watchRestartFiles();
  startServer();
}

void main();
