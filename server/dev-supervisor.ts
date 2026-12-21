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
 *   this one alone is passed on, and SIGHUP (the terminal closed) is passed
 *   on as SIGTERM. Either way this process exits with the server's exit code
 *   once it has gone. A stop that arrives while a restart is draining the old
 *   server ends there: no new server is started (`decideOnServerExit`).
 * - **A server that exits on its own** ends `npm run dev` with its code,
 *   unless it failed within a few seconds of a restart (a change that does
 *   not start): then this process waits for the next change to a listed file
 *   and tries again. A change to any other file does not wake it.
 *
 * A change to this file itself, or to `server/dev-restart.ts`, needs a manual
 * restart.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { DEV_RESTART_FILES, decideOnServerExit } from './dev-restart';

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
let startedAt = 0;
let restartedAt = 0;
let restarting = false;
let stopping = false;

function startServer(): void {
  startedAt = Date.now();
  const child = spawn(process.execPath, [DEV_ENTRY], {
    cwd: ROOT,
    env: process.env,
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
    process.exit(exitCode);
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
  if (!server) process.exit(0);
  // Ctrl-C has reached the server too; a second SIGINT inside the lifecycle's
  // repeat window counts as the same stop (lib/process-lifecycle.ts).
  server.kill(signal);
}

process.on('SIGINT', () => passOn('SIGINT'));
process.on('SIGTERM', () => passOn('SIGTERM'));
// The terminal closed: stop the server gracefully rather than leave it holding
// the port and the instance lock.
process.on('SIGHUP', () => passOn('SIGTERM'));

watchRestartFiles();
startServer();
