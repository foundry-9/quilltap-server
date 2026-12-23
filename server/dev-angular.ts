/**
 * The Angular dev server (`ng serve`) as a child of `npm run dev`
 * (docs/developer/features/v5-0-cutover.md §5.2). `server/dev-supervisor.ts`
 * owns it: started once, before the first server, left alone when the server
 * restarts, stopped when `npm run dev` stops.
 *
 * Run as `node node_modules/@angular/cli/bin/ng.js serve`, not through npm, so
 * that a signal sent to the child reaches `ng` itself.
 *
 * Loaded by the supervisor, so of `lib/` it imports only the list of variables
 * withheld from child processes (`lib/process/withheld-env.ts`, which imports
 * nothing): `childProcessEnv` itself would load the logger.
 */

import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { connect } from 'node:net';
import path from 'node:path';
import { createInterface } from 'node:readline';

import semver from 'semver';

import { withoutWithheldEnv } from '../lib/process/withheld-env';

import { resolveNgDevUrl, resolveUi } from './ui-choice';

type Env = Record<string, string | undefined>;

/** What `npm run dev` does about the Angular dev server. */
export type AngularDevPlan =
  /** The UI is React, or the settings are ones the server itself will refuse. */
  | { kind: 'none' }
  /** `QUILLTAP_NG_DEV_URL` names a server this process cannot start. */
  | { kind: 'elsewhere'; url: URL }
  /** Start `ng serve` at `url`, unless something answers there already. */
  | { kind: 'local'; url: URL; ngArgs: string[] };

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** Decides from the environment as the server will see it (the `.env` files included). */
export function planAngularDev(env: Env): AngularDevPlan {
  if (env.NODE_ENV === 'production') return { kind: 'none' };
  let url: URL;
  try {
    if (resolveUi(env.QUILLTAP_UI) !== 'angular') return { kind: 'none' };
    url = resolveNgDevUrl(env);
  } catch {
    // The server stops at start with the reason; one message is enough.
    return { kind: 'none' };
  }
  if (url.protocol !== 'http:' || !LOOPBACK_HOSTS.has(url.hostname)) return { kind: 'elsewhere', url };
  const host = url.hostname.replace(/^\[|\]$/g, '');
  return { kind: 'local', url, ngArgs: ['serve', '--host', host, '--port', url.port || '80'] };
}

/**
 * What is wrong with this Node for the installed Angular CLI, and the cure, in
 * one line; null when it will do. The CLI's own `engines.node` is the measure.
 * Null too when that cannot be read: `ng` then says what is wrong itself.
 */
export function nodeProblem(cwd: string, version: string = process.versions.node): string | null {
  let range: string;
  try {
    const manifest = JSON.parse(readFileSync(path.join(cwd, 'node_modules', '@angular', 'cli', 'package.json'), 'utf8')) as {
      engines?: { node?: string };
    };
    range = semver.validRange(manifest.engines?.node) ? (manifest.engines?.node ?? '') : '';
  } catch {
    return null;
  }
  if (!range || semver.satisfies(version, range)) return null;
  // Of `^22.22.3 || ^24.15.0 || >=26.0.0`, the part for this Node's major, or the newest.
  const floors = range.split('||').flatMap((part) => semver.minVersion(part) ?? []);
  const floor = floors.find(({ major }) => major === semver.major(version)) ?? floors[floors.length - 1];
  return (
    `This is Node ${version}, and the Angular app needs Node ${floor.version} or later: ` +
    `run \`nvm use ${floor.major}\` (\`nvm install ${floor.major}\` if that is still too old), then \`npm run dev\` again.`
  );
}

/** Whether something accepts connections at `url`. */
export function isAnswering(url: URL, timeoutMs = 1_000): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: url.hostname.replace(/^\[|\]$/g, ''), port: Number(url.port || 80) });
    const done = (answer: boolean): void => {
      socket.destroy();
      resolve(answer);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

/** How long `ng serve` has to stop on SIGTERM before it is killed. */
const STOP_GRACE_MS = 3_000;

export interface AngularDevServer {
  readonly pid: number | undefined;
  /** Stops it and resolves once it is gone. Safe to call more than once. */
  stop(): Promise<void>;
  /** Kills it at once: the last resort of a process that is itself exiting. */
  kill(): void;
}

export interface AngularDevServerOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  ngArgs: string[];
  /** Receives each line it prints. */
  onLine: (line: string) => void;
  /** Called when it exits without having been stopped here. */
  onUnexpectedExit: (how: string) => void;
  /** The script Node runs; only a test gives another. */
  script?: string;
  stopGraceMs?: number;
}

/** Starts `ng serve`. */
export function startAngularDevServer(options: AngularDevServerOptions): AngularDevServer {
  const script = options.script ?? path.join(options.cwd, 'node_modules', '@angular', 'cli', 'bin', 'ng.js');
  // `ng serve` prefers PORT to its own `--port`, and PORT is Quilltap's port.
  const env = withoutWithheldEnv(options.env);
  delete env.PORT;
  // No terminal on stdin: with one, `ng` asks a question when the port is taken.
  const child = spawn(process.execPath, [script, ...options.ngArgs], {
    cwd: options.cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stopping = false;
  let gone = false;
  const exited = new Promise<void>((resolve) => {
    const finished = (how: string): void => {
      if (gone) return;
      gone = true;
      resolve();
      if (!stopping) options.onUnexpectedExit(how);
    };
    child.once('exit', (code, signal) => finished(signal ?? `code ${code}`));
    child.once('error', (error) => finished(error.message));
  });
  for (const stream of [child.stdout, child.stderr]) createInterface({ input: stream }).on('line', options.onLine);

  return {
    pid: child.pid,
    async stop() {
      if (gone) return;
      if (!stopping) {
        stopping = true;
        child.kill('SIGTERM');
        const timer = setTimeout(() => child.kill('SIGKILL'), options.stopGraceMs ?? STOP_GRACE_MS);
        void exited.then(() => clearTimeout(timer));
      }
      await exited;
    },
    kill() {
      stopping = true;
      if (!gone) child.kill('SIGKILL');
    },
  };
}
