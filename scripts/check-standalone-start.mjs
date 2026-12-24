#!/usr/bin/env node
/**
 * The start check: prove that a release tarball starts and works
 * (docs/developer/features/v5-0-server.md §5.9). "The proof is a start, not a
 * file listing": a tree can hold every file and still not start, because
 * everything it needs at run time was being found in the repository around it.
 *
 * It takes a tarball (scripts/build-standalone-tarball.mjs builds one) and,
 * in a temporary folder with no `node_modules` above it:
 *
 *   1. installs the `quilltap` launcher as npm would (`npm pack`, then its
 *      dependencies) and lays the tarball in the launcher's own cache
 *      with the launcher's own code, as if it had just downloaded it;
 *   2. starts it with the launcher (`quilltap -d <data> -p <port>`), which
 *      links the native modules and runs `node server.js`, against a new data
 *      folder on 127.0.0.1: health, help pages, bundled plugins and themes, a
 *      page, first-run setup with a passphrase, a job through the job child, a
 *      plugin's API route, both WebSockets (a shell answers in the terminal),
 *      a PDF's text (pdfjs-dist, with @napi-rs/canvas loaded), a theme installed with a
 *      TrueType font (fontkit, and wawoff2's encoder);
 *   3. stops it with SIGTERM: a clean exit, the instance lock released, no
 *      process left;
 *   4. starts it again, now with `QUILLTAP_UI=react` (the first start sets no
 *      UI and must serve the Angular app): locked, 423, then unlocked through the API, start-up
 *      finished, the queue going on, and stopped again;
 *   5. reads the log of both runs for errors and for the two warnings that
 *      mean a half-working package, and every file the run left for the
 *      passphrase, which must be in none.
 *
 * Everything it starts it stops, and the folder is removed, on failure too.
 * The passphrase is made up for the run and never printed. macOS and Linux;
 * needs npm and the network, for the launcher's dependencies, and the `zip`
 * command, which Quilltap itself uses.
 *
 * Node built-ins only: the CI job that runs it installs nothing.
 *
 * Usage: node scripts/check-standalone-start.mjs [tarball] [--keep]
 *   tarball  default: quilltap-standalone-<version>.tar.gz in the repository root
 *   --keep   leave the temporary folder (logs included) for a look afterwards
 */

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { PROJECT_ROOT, cliDependencies } from './lib/standalone-tree.mjs';

/** A first start creates the databases; a CI runner is slower than a desk. */
const START_TIMEOUT_MS = 120_000;
const STEP_TIMEOUT_MS = 60_000;
/** The server's own drain window is five seconds; a clean stop is well inside this. */
const STOP_TIMEOUT_MS = 20_000;

const args = process.argv.slice(2);
const keep = args.includes('--keep');
const version = JSON.parse(readFileSync(join(PROJECT_ROOT, 'package.json'), 'utf8')).version;
const tarball = resolve(args.find((arg) => !arg.startsWith('--')) ?? join(PROJECT_ROOT, `quilltap-standalone-${version}.tar.gz`));

if (process.platform === 'win32') {
  console.error('check-standalone-start: runs on macOS and Linux only');
  process.exit(1);
}
if (existsSync('/.dockerenv')) {
  // The server would keep its data in /app/quilltap, not in the folder it is given.
  console.error('check-standalone-start: does not run inside a container (Quilltap keeps its data elsewhere there)');
  process.exit(1);
}
// The server shells out to it to pack a theme, and for a backup.
if (spawnSync('zip', ['-v'], { stdio: 'ignore' }).status !== 0) {
  console.error('check-standalone-start: needs the `zip` command, as Quilltap itself does');
  process.exit(1);
}
if (!existsSync(tarball)) {
  console.error(`check-standalone-start: ${tarball} not found. Build it first: npm run build:standalone`);
  process.exit(1);
}

const work = realpathSync(mkdtempSync(join(tmpdir(), 'quilltap-start-check-')));
const launcherDir = join(work, 'launcher');
const launcherBin = join(launcherDir, 'bin', 'quilltap.js');
const homeDir = join(work, 'home');
const tempDir = join(work, 'tmp');
const dataDir = join(work, 'data');
const lockFile = join(dataDir, 'data', 'quilltap.lock');
const secrets = [randomBytes(18).toString('base64url')];
const passphrase = secrets[0];

/** What the launcher and the server see: nothing of this shell's settings, and a home of their own. */
const cleanEnv = {
  PATH: process.env.PATH,
  LANG: process.env.LANG ?? 'C.UTF-8',
  TMPDIR: tempDir,
  HOME: homeDir,
  LOG_LEVEL: 'debug',
  LOG_OUTPUT: 'both',
};

/** The launcher now running: `{ process, exit, output, base }`. */
let running = null;

/** What each start printed, whole, for the passphrase search. */
const printed = [];

function check(condition, message) {
  if (!condition) throw new Error(message);
}

let stepNumber = 0;
async function step(title, run) {
  const from = Date.now();
  const detail = await run();
  stepNumber += 1;
  console.log(`  ok ${String(stepNumber).padStart(2)}  ${title}${detail ? ` (${detail})` : ''}  ${Date.now() - from} ms`);
}

/** Try `probe` until it gives a value, the launcher exits, or time runs out. */
async function until(what, probe, timeoutMs = STEP_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  let last = '';
  for (;;) {
    if (running?.exit) throw new Error(`the server exited (${JSON.stringify(running.exit)}) while waiting for ${what}`);
    try {
      const value = await probe();
      if (value) return value;
    } catch (error) {
      last = ` (last: ${error.message})`;
    }
    if (Date.now() > deadline) throw new Error(`timed out after ${timeoutMs / 1000} s waiting for ${what}${last}`);
    await sleep(150);
  }
}

/** `body` goes as JSON, `form` (a FormData) as an upload. */
async function request(path, { method = 'GET', body, form } = {}) {
  const response = await fetch(`${running.base}${path}`, {
    method,
    redirect: 'manual',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: form ?? (body === undefined ? undefined : JSON.stringify(body)),
    signal: AbortSignal.timeout(STEP_TIMEOUT_MS),
  });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch { /* a page */ }
  return { status: response.status, type: response.headers.get('content-type') ?? '', text, json };
}

/** A request whose status must be `expected`. */
async function expectStatus(expected, path, options) {
  const answer = await request(path, options);
  check(answer.status === expected, `${options?.method ?? 'GET'} ${path} answered ${answer.status}, not ${expected}: ${answer.text.slice(0, 300)}`);
  return answer;
}

/** Every process now running, as `{ pid, ppid, group, command }`. */
function processes() {
  const listing = execFileSync('ps', ['-axo', 'pid=,ppid=,pgid=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return listing.split('\n').flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    return match ? [{ pid: Number(match[1]), ppid: Number(match[2]), group: Number(match[3]), command: match[4] }] : [];
  });
}

/** The server's log records, both runs, in order. */
function logRecords() {
  const dir = join(dataDir, 'logs');
  return readdirSync(dir)
    .filter((name) => name.startsWith('combined') && name.endsWith('.log'))
    .flatMap((name) => readFileSync(join(dir, name), 'utf8').split('\n'))
    .flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });
}

function freePort() {
  return new Promise((done, failed) => {
    const probe = createServer();
    probe.once('error', failed);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });
}

/** `quilltap -d <data> -p <port>`: the launcher links the natives and forks `node server.js`. `env` adds to what it sees. */
async function start(env = {}) {
  const port = await freePort();
  // Its own process group, so that whatever is left of it can be found and stopped.
  const child = spawn(process.execPath, [launcherBin, '-d', dataDir, '-p', String(port)], {
    cwd: work,
    env: { ...cleanEnv, ...env },
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const state = { process: child, exit: null, output: '', base: `http://127.0.0.1:${port}` };
  running = state;
  const run = printed.push('') - 1;
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8');
    stream.on('data', (text) => {
      state.output = (state.output + text).slice(-200_000);
      printed[run] += text;
    });
  }
  child.once('exit', (code, signal) => { state.exit = { code, signal }; });
}

/** SIGTERM to the launcher, which passes it to the server. */
async function stop() {
  const { process: child } = running;
  child.kill('SIGTERM');
  const deadline = Date.now() + STOP_TIMEOUT_MS;
  while (running.exit === null) {
    check(Date.now() < deadline, `the server was still running ${STOP_TIMEOUT_MS / 1000} s after SIGTERM`);
    await sleep(50);
  }
  const { exit } = running;
  check(exit.code === 0, `the launcher ended with ${JSON.stringify(exit)}, not status 0`);
  const left = processes().filter((entry) => entry.group === child.pid || entry.command.includes(work));
  check(left.length === 0, `still running after the stop: ${left.map((entry) => `${entry.pid} ${entry.command}`).join('; ')}`);
  check(!existsSync(lockFile), 'the instance lock is still held after the stop');
  running = null;
}

/** Stop whatever still runs and remove the folder. Synchronous: also called on a signal. */
function cleanUp() {
  if (running) {
    try {
      process.kill(-running.process.pid, 'SIGKILL');
    } catch { /* already gone */ }
  }
  for (const { pid, command } of processes()) {
    if (pid !== process.pid && command.includes(work)) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch { /* already gone */ }
    }
  }
  if (keep) console.log(`Kept: ${work}`);
  else rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

// ----------------------------------------------------------------------------
// Preparing
// ----------------------------------------------------------------------------

/** Run a command to its end; its output is shown only when it fails. */
function runQuietly(command, commandArgs, options) {
  const result = spawnSync(command, commandArgs, { encoding: 'utf8', ...options });
  if (result.status !== 0) throw new Error(`${command} ${commandArgs.join(' ')} failed:\n${result.stdout}\n${result.stderr}`);
  return result.stdout.trim();
}

/**
 * The launcher as npm gives it to a user: the packed package with its
 * dependencies installed. They are pinned to the versions the root lockfile
 * holds (the root depends on every one of them), so a release of one of them
 * cannot change what this run proves.
 */
function installLauncher() {
  const source = join(PROJECT_ROOT, 'packages', 'quilltap');
  const packed = runQuietly('npm', ['pack', '--silent', '--pack-destination', work], { cwd: source }).split('\n').pop();
  mkdirSync(launcherDir);
  runQuietly('tar', ['-xzf', join(work, packed), '-C', launcherDir, '--strip-components', '1']);
  const manifestFile = join(launcherDir, 'package.json');
  const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
  const locked = JSON.parse(readFileSync(join(PROJECT_ROOT, 'package-lock.json'), 'utf8')).packages;
  const names = Object.keys(manifest.dependencies);
  cliDependencies().forEach((installedAs, index) => {
    const version = locked[`node_modules/${installedAs}`]?.version;
    check(version, `${names[index]}, which the launcher needs, is not in the root lockfile`);
    manifest.dependencies[names[index]] = version;
  });
  writeFileSync(manifestFile, JSON.stringify(manifest, null, 2));
  runQuietly('npm', ['install', '--omit=dev', '--no-audit', '--no-fund', '--no-package-lock'], { cwd: launcherDir });
  return `quilltap ${manifest.version}; ${names.map((name) => `${name}@${manifest.dependencies[name]}`).join(', ')}`;
}

/**
 * Lay the tarball where the launcher keeps a version it has downloaded, with
 * the launcher's own functions for the cache's place, the extraction and the
 * completeness test, so its start finds it there and downloads nothing.
 */
function installTarball() {
  const program = `
    const fs = require('fs');
    const path = require('path');
    const cache = require(process.argv[1] + '/lib/download-manager.js');
    const { extractTarGz } = require(process.argv[1] + '/lib/tar-extract.js');
    const { version } = require(process.argv[1] + '/package.json');
    (async () => {
      const dir = cache.versionDir(cache.getCacheRoot(), version);
      fs.mkdirSync(dir, { recursive: true });
      await extractTarGz(process.argv[2], dir);
      const shipped = require(dir + '/package.json').version;
      if (shipped !== version) throw new Error('the tarball holds ' + shipped + ', the launcher runs ' + version);
      fs.writeFileSync(path.join(dir, '.version'), version, 'utf-8');
      if (!cache.isVersionComplete(dir)) throw new Error('the launcher does not take the extracted tarball for a complete version');
      console.log(dir);
    })().catch((error) => { console.error(error.message); process.exit(1); });
  `;
  const tree = runQuietly(process.execPath, ['-e', program, launcherDir, tarball], { env: cleanEnv, cwd: work }).split('\n').pop();
  for (let dir = dirname(tree); dir !== dirname(dir); dir = dirname(dir)) {
    check(!existsSync(join(dir, 'node_modules')), `${join(dir, 'node_modules')} is above the tree; a package missing from it would be found there`);
  }
  return tree;
}

const FIXTURE_PLUGIN = 'qtap-plugin-start-check';

/**
 * No bundled plugin has an API route, so a development plugin with one goes in
 * the instance's `plugins/dev/` folder. Its handler uses both packages the
 * host lends.
 */
function installFixturePlugin() {
  const dir = join(dataDir, 'plugins', 'dev', FIXTURE_PLUGIN);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    name: FIXTURE_PLUGIN,
    title: 'Start check',
    description: 'One API route, for scripts/check-standalone-start.mjs.',
    version: '1.0.0',
    contract: 1,
    sdkVersion: '1.0.0',
    author: { name: 'Quilltap' },
    license: 'MIT',
    main: 'index.js',
    capabilities: ['API_ROUTES'],
    enabledByDefault: true,
    apiRoutes: [{ path: '/api/start-check', methods: ['GET'], handler: 'route.js' }],
  }, null, 2));
  writeFileSync(join(dir, 'index.js'), 'module.exports = {};\n');
  writeFileSync(join(dir, 'route.js'), [
    "const { z } = require('zod');",
    "const { CONTRACT_VERSION } = require('@quilltap/plugin-sdk');",
    "exports.GET = async (request, context) => Response.json({ contract: CONTRACT_VERSION, parsed: z.string().parse('lent'), plugin: context.plugin });",
    '',
  ].join('\n'));
}

// ----------------------------------------------------------------------------
// Checking the running server
// ----------------------------------------------------------------------------

async function pluginRouteAnswers() {
  const { json } = await expectStatus(200, '/api/plugin-routes/start-check');
  check(json?.contract === 1 && json.parsed === 'lent' && json.plugin === FIXTURE_PLUGIN, `the plugin route answered ${JSON.stringify(json)}`);
}

/** The job child's pid: the server's forked process, running the tree's own bundle. */
function jobChildPid(tree) {
  const entry = join(tree, 'dist', 'server', 'child-entry.mjs');
  const child = processes().find(({ command, group }) => group === running.process.pid && command.includes(entry));
  check(child, `no process runs ${entry}`);
  return `pid ${child.pid}`;
}

/** One job, started through the API and done by the job child. */
async function jobRoundTrip(tree) {
  const { json } = await expectStatus(201, '/api/v1/system/jobs', { method: 'POST', body: { type: 'LLM_LOG_CLEANUP', payload: {} } });
  await until('the job to complete', async () => {
    const { json: job } = await request(`/api/v1/system/jobs/${json.jobId}`);
    const status = job?.job?.status ?? job?.status;
    if (status === 'FAILED' || status === 'DEAD') throw new Error(`the job is ${status}`);
    return status === 'COMPLETED';
  });
  return jobChildPid(tree);
}

/**
 * After the restart the queue usually holds what the first run left, the
 * embeddings of the help pages among it, and a job started now would wait half
 * a minute for its turn: any job done since the restart is the proof. One is
 * started all the same, so there is a job to do when the first run left none.
 */
async function queuedJobsGoOn(tree, since) {
  await expectStatus(201, '/api/v1/system/jobs', { method: 'POST', body: { type: 'LLM_LOG_CLEANUP', payload: {} } });
  await until('a job to complete after the restart', () =>
    logRecords().some(({ message, timestamp }) => message === 'Job completed' && Date.parse(timestamp) > since));
  return jobChildPid(tree);
}

/** The server and its child each loaded every plugin found, with none failing, `runs` starts so far. */
async function pluginsLoadedInBoth(runs) {
  const counts = await until('the plugins to load in the server and in the job child', () => {
    const records = logRecords();
    const server = records.filter(({ message }) => message === 'Plugin system initialized successfully');
    const child = records.filter(({ message }) => message === 'Plugin registry initialized in child');
    return server.length >= runs && child.length >= runs ? [server.at(-1).context, child.at(-1).context] : null;
  });
  const bundled = readdirSync(join(PROJECT_ROOT, 'plugins', 'dist')).filter((name) => name.startsWith('qtap-plugin-')).length;
  for (const { total, enabled, errors } of counts) {
    check(errors === 0 && total === bundled + 1 && enabled === total, `expected ${bundled} bundled plugins and the fixture, all loaded; got ${JSON.stringify(counts.map((c) => [c.total, c.enabled, c.errors]))}`);
  }
  return `${counts[0].total} plugins in each`;
}

/** How a page of each UI names its script. */
const PAGE_SCRIPT = {
  angular: /<script src="([^":]+\.js)" type="module">/,
  react: /(\/_next\/static\/chunks\/[^"'\\ ]+\.js)/,
};

async function pageRenders(path, ui) {
  const { text, type } = await expectStatus(200, path);
  check(type.startsWith('text/html'), `${path} is ${type}`);
  const script = PAGE_SCRIPT[ui].exec(text)?.[1];
  check(script, `${path} names no script of the ${ui} app`);
  const answer = await expectStatus(200, new URL(script, `${running.base}/`).pathname);
  check(answer.type.includes('javascript'), `${script} is ${answer.type}`);
}

/** Open a WebSocket, then resolve with it, or reject. */
function openSocket(path) {
  return new Promise((done, failed) => {
    const socket = new WebSocket(`${running.base.replace('http', 'ws')}${path}`);
    const timer = setTimeout(() => failed(new Error(`${path} did not open`)), STEP_TIMEOUT_MS);
    socket.addEventListener('open', () => { clearTimeout(timer); done(socket); }, { once: true });
    socket.addEventListener('error', () => { clearTimeout(timer); failed(new Error(`${path} refused the connection`)); }, { once: true });
  });
}

async function closeSocket(socket) {
  if (socket.readyState === WebSocket.CLOSED) return;
  const closed = new Promise((done) => socket.addEventListener('close', done, { once: true }));
  socket.close();
  await Promise.race([closed, sleep(5000)]);
}

/** The invalidation stream: a job started through the API is announced on it. */
async function realtimeSocket() {
  const socket = await openSocket('/api/v1/system/realtime/stream');
  const heard = [];
  socket.addEventListener('message', ({ data }) => heard.push(String(data)));
  await expectStatus(201, '/api/v1/system/jobs', { method: 'POST', body: { type: 'LLM_LOG_CLEANUP', payload: {} } });
  await until('an event on the realtime stream', () => heard.some((data) => data.includes('"topic":"jobs"')));
  await closeSocket(socket);
}

/** A terminal in a chat between the two sample characters: a real shell does a sum. */
async function terminalSocket() {
  const { json: { characters } } = await expectStatus(200, '/api/v1/characters');
  check(characters.length >= 2, 'the sample characters of first-startup/ are missing');
  // Nothing calls this address: a chat needs a profile, and no turn is taken.
  const { json: { profile } } = await expectStatus(201, '/api/v1/connection-profiles', {
    method: 'POST',
    body: { name: 'Start check', provider: 'OLLAMA', modelName: 'none', baseUrl: 'http://127.0.0.1:9' },
  });
  const { json: { chat } } = await expectStatus(201, '/api/v1/chats', {
    method: 'POST',
    body: {
      title: 'Start check',
      participants: [
        { type: 'CHARACTER', characterId: characters[0].id, controlledBy: 'user' },
        { type: 'CHARACTER', characterId: characters[1].id, controlledBy: 'llm', connectionProfileId: profile.id },
      ],
    },
  });
  const { json: { session } } = await expectStatus(201, '/api/v1/terminals', { method: 'POST', body: { chatId: chat.id, shell: '/bin/sh' } });
  const socket = await openSocket(`/api/v1/terminals/${session.id}/stream`);
  let screen = '';
  socket.addEventListener('message', ({ data }) => { screen += String(data); });
  socket.send(JSON.stringify({ type: 'input', data: 'echo sum-$((40+2))\n' }));
  await until('the shell to answer', () => screen.includes('sum-42'));
  await closeSocket(socket);
}

/** A one-page PDF that says `text`. */
function pdfSaying(text) {
  const stream = `BT /F1 24 Tf 72 700 Td (${text}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const at = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return at;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((at) => `${String(at).padStart(10, '0')} 00000 n \n`).join('')}`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

/**
 * A PDF uploaded to a document store has its text extracted by pdfjs-dist.
 * As it loads, pdfjs-dist loads @napi-rs/canvas and takes DOMMatrix and Path2D
 * from it. Text alone does not need them (nothing in the server draws a page),
 * so whether the platform's canvas loaded is read from the warnings pdfjs-dist
 * prints when it did not.
 */
async function pdfTextExtracted() {
  const { json: { mountPoints } } = await expectStatus(200, '/api/v1/mount-points');
  const store = mountPoints.find(({ mountType }) => mountType === 'database');
  check(store, 'the new instance has no database document store');
  const form = new FormData();
  form.set('file', new File([pdfSaying('Sum is 42')], 'start-check.pdf', { type: 'application/pdf' }));
  form.set('path', 'start-check.pdf');
  await expectStatus(201, `/api/v1/mount-points/${store.id}/blobs`, { method: 'POST', form });
  const { json: { blobs } } = await expectStatus(200, `/api/v1/mount-points/${store.id}/blobs`);
  const blob = blobs.find(({ relativePath }) => relativePath === 'start-check.pdf');
  check(blob?.extractedText?.includes('Sum is 42'), `the PDF's text was not extracted: ${blob?.extractionStatus}, ${blob?.extractionError}`);
  const warning = /Cannot (?:load "@napi-rs\/canvas"|polyfill `\w+`)[^\n]*/.exec(printed.join('\n'))?.[0];
  check(!warning, `pdfjs-dist went without its canvas: ${warning}`);
}

/**
 * A theme draft with a TrueType font, installed: fontkit reads the font and
 * wawoff2 encodes it as WOFF2. The font is one of the tarball's own bundled
 * themes', unpacked to TrueType by the tarball's own wawoff2.
 */
async function themeFontConverted(tree) {
  const source = join(tree, 'themes', 'bundled', 'rains', 'fonts', 'NunitoSans-Regular.woff2');
  const program = "require(process.argv[1]).decompress(require('fs').readFileSync(process.argv[2])).then((font) => require('fs').writeFileSync(process.argv[3], font))";
  const trueType = join(tempDir, 'StartCheck.ttf');
  runQuietly(process.execPath, ['-e', program, join(tree, 'node_modules', 'wawoff2'), source, trueType], { env: cleanEnv, cwd: work });

  const { json: { draft } } = await expectStatus(201, '/api/v1/theme-drafts', { method: 'POST', body: { name: 'Start check' } });
  const form = new FormData();
  form.set('file', new File([readFileSync(trueType)], 'StartCheck.ttf', { type: 'font/ttf' }));
  form.set('manifestRevision', draft.manifestRevision);
  form.set('license', 'OFL-1.1');
  await expectStatus(200, `/api/v1/theme-drafts/${draft.id}?action=add-font`, { method: 'POST', form });
  const { json: { result } } = await expectStatus(200, `/api/v1/theme-drafts/${draft.id}?action=install`, { method: 'POST' });
  const converted = Object.values(result.fontConversion);
  check(converted.length === 1 && converted[0].endsWith('.woff2'), `the font was not converted: ${JSON.stringify(result.fontConversion)}`);
}

async function startupFinished() {
  await until('start-up to finish', async () => {
    const { json } = await request('/api/v1/system/startup-status');
    if (json?.errorMessage) throw new Error(json.errorMessage);
    return json?.isReady === true && json.phase === 'complete';
  }, START_TIMEOUT_MS);
}

function logIsClean() {
  const records = logRecords();
  const never = [
    'Plugins are lent a different copy of a package',
    'Could not check the copy of a package lent to plugins',
    'Help directory not found',
    'Shutdown timed out, forcing exit',
  ];
  const bad = records.filter(({ level, message }) => level === 'error' || never.some((text) => String(message).includes(text)));
  check(bad.length === 0, `the log holds ${bad.length} record(s) it must not:\n${bad.slice(0, 10).map((record) => JSON.stringify(record).slice(0, 600)).join('\n')}`);
  check(records.some(({ message }) => message === "Plugins are lent the host's own copy"), 'the log does not say that plugins share the host\'s copy of zod');
  return `${records.length} records, ${records.filter(({ level }) => level === 'warn').length} warnings`;
}

/** Every file under the work folder: what `--keep` would leave, logs, databases and key file included. */
function passphraseIsNowhere() {
  let files = 0;
  const holding = [];
  const search = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) search(path);
      else if (entry.isFile()) {
        files += 1;
        if (readFileSync(path).includes(passphrase)) holding.push(path);
      }
    }
  };
  search(work);
  check(holding.length === 0, `the passphrase is in ${holding.join(', ')}`);
  check(!printed.some((text) => text.includes(passphrase)), "the passphrase is in the server's output");
  return `${files} files`;
}

// ----------------------------------------------------------------------------

async function main() {
  console.log(`Start check: ${tarball}`);
  console.log(`  in ${work}, Node ${process.version}, ${process.platform}-${process.arch}`);
  mkdirSync(homeDir);
  mkdirSync(tempDir);
  mkdirSync(dataDir);
  let tree = '';

  await step('the launcher installs as npm would install it', installLauncher);
  await step('the launcher takes the extracted tarball for a complete version', () => { tree = installTarball(); });
  installFixturePlugin();

  console.log('First start, new data folder');
  await start();
  await step('/api/health answers healthy', async () => {
    await until('/api/health', async () => (await request('/api/health')).json?.status === 'healthy', START_TIMEOUT_MS);
  });
  await step('start-up finishes', startupFinished);
  await step('first-run setup sets a passphrase', async () => {
    const before = await expectStatus(200, '/api/v1/system/unlock');
    check(before.json.state === 'needs-setup', `a new instance is ${before.json.state}, not needs-setup`);
    const { json } = await expectStatus(200, '/api/v1/system/unlock?action=setup', { method: 'POST', body: { passphrase } });
    check(json.pepper && json.requiresRestart === false, 'setup gave no key, or wants a restart');
    secrets.push(json.pepper);
    const after = await expectStatus(200, '/api/v1/system/unlock');
    check(after.json.state === 'resolved' && after.json.hasUserPassphrase === true, `after setup the instance is ${JSON.stringify(after.json)}`);
  });
  await step('the help pages were read', async () => {
    check(existsSync(join(tree, 'help')), 'the tarball holds no help/');
    const { json } = await expectStatus(200, '/api/v1/help-docs');
    const shipped = readdirSync(join(tree, 'help')).length;
    check(json.documents.length === shipped, `${json.documents.length} help pages, ${shipped} files in help/`);
    return `${shipped} pages`;
  });
  await step('the bundled themes are there', async () => {
    const { json } = await expectStatus(200, '/api/v1/themes');
    check(json.themes.some(({ id }) => id === 'art-deco'), 'Art Deco is missing');
    return `${json.themes.length} themes`;
  });
  await step('a page of the Angular app, the default UI, is served with its script', () => pageRenders('/workspace?open=home', 'angular'));
  await step('a job goes to the job child in dist/server/ and back', () => jobRoundTrip(tree));
  await step('the bundled plugins loaded in the server and in the job child', () => pluginsLoadedInBoth(1));
  await step('a plugin route answers, with the lent SDK and zod', pluginRouteAnswers);
  await step('the realtime WebSocket opens and hears an event', realtimeSocket);
  await step('the terminal WebSocket opens and a shell answers', terminalSocket);
  await step('a PDF gives its text, and pdfjs-dist has its native canvas', pdfTextExtracted);
  await step('a theme installs with its font as WOFF2 (fontkit, wawoff2)', () => themeFontConverted(tree));
  await step('SIGTERM stops it cleanly and releases the lock', stop);

  console.log('Second start, same data folder, passphrase set, QUILLTAP_UI=react');
  const restartedAt = Date.now();
  await start({ QUILLTAP_UI: 'react' });
  await step('it comes up locked: 423, and the React app renders', async () => {
    await until('a locked /api/health', async () => (await request('/api/health')).status === 423, START_TIMEOUT_MS);
    await expectStatus(423, '/api/v1/characters');
    await expectStatus(423, '/api/plugin-routes/start-check');
    await pageRenders('/unlock', 'react');
  });
  await step('a wrong passphrase is refused', () => expectStatus(401, '/api/v1/system/unlock?action=unlock', { method: 'POST', body: { passphrase: 'not it' } }).then(() => ''));
  await step('the passphrase unlocks it and start-up finishes', async () => {
    await expectStatus(200, '/api/v1/system/unlock?action=unlock', { method: 'POST', body: { passphrase } });
    await startupFinished();
    await expectStatus(200, '/api/health');
  });
  await step('the first run\'s data is there', async () => {
    const { text } = await expectStatus(200, '/api/v1/chats');
    check(text.includes('Start check'), 'the chat of the first run is gone');
  });
  await step('the job child goes on with the queue', () => queuedJobsGoOn(tree, restartedAt));
  await step('the plugins loaded in the server and in the job child', () => pluginsLoadedInBoth(2));
  await step('the plugin route answers', pluginRouteAnswers);
  await step('SIGTERM stops it cleanly and releases the lock', stop);
  await step('the log has no error, no second copy of a lent package, and no missing help', logIsClean);
  await step('the passphrase is in no file and no output of the run', passphraseIsNowhere);
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.once(signal, () => {
    cleanUp();
    process.exit(1);
  });
}

const redact = (text) => secrets.reduce((result, secret) => result.replaceAll(secret, '[redacted]'), text);
const startedAt = Date.now();
try {
  await main();
  console.log(`✅ The tarball starts and works (${Math.round((Date.now() - startedAt) / 1000)} s)`);
} catch (error) {
  console.error('');
  console.error(`❌ The start check failed: ${redact(error.message)}`);
  if (running?.output) console.error(`\nThe last of the server's output:\n${redact(running.output.slice(-6000))}`);
  process.exitCode = 1;
} finally {
  cleanUp();
}
