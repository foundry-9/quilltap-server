#!/usr/bin/env node
// Build-time overlay for the Next.js standalone tree.
//
// Compiles our server entry (server/main.ts, with the API routes under
// server/routes), each dynamically-loaded WebSocket handler (terminal PTY
// stream, realtime invalidation stream), and the forked background-job child
// entry into a target standalone directory, then drops the shared bootstrap
// shim over Next's auto-generated server.js.
//
// Single source of truth for esbuild flags + the child's externals list.
// Used by:
//   - Dockerfile                                    (local docker build)
//   - .github/workflows/release.yml :: build-app    (published images)
//   - scripts/build-standalone-tarball.mjs           (npx quilltap / shell+direct)
//
// Usage: node scripts/build-standalone-overlay.mjs [targetDir]
//   targetDir defaults to <projectRoot>/.next/standalone
import { execSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(SCRIPT_DIR, '..');

const targetArg = process.argv[2];
const TARGET_DIR = targetArg
  ? resolve(targetArg)
  : join(PROJECT_ROOT, '.next', 'standalone');

if (!existsSync(TARGET_DIR)) {
  console.error(`build-standalone-overlay: target directory not found: ${TARGET_DIR}`);
  process.exit(1);
}

// Server-side entries (server/main.ts and the two WebSocket handlers) bundle
// their whole JavaScript dependency graph, as the child does, and keep external
// only what must load from <standalone>/node_modules/: the child's natives and
// file-locating packages below, `next` (it renders the pages), `ws`, `zod` and
// `openai` (the plugin loader lends them to plugins from disk, so the host must
// use the same copy), and `wawoff2` (it loads its WebAssembly from its own
// folder). Each is in next.config.js outputFileTracingIncludes or traced by the
// pages. Next compiled the API routes until the 5.0 port's V3 moved them out of
// app/, and its tracing copied their packages; nothing traces them now, so they
// are bundled here.
const ESBUILD_SERVER = '--bundle --platform=node --target=node24 --format=cjs --tsconfig=tsconfig.json --log-override:empty-import-meta=error';

// Child entry bundles the FULL JS dep graph and externalizes only true natives.
// Next's outputFileTracing only sees what HTTP routes import — anything reachable
// only through the handler graph (yaml via knowledge-injector → markdown-parser,
// for instance) gets webpack-bundled into the route chunks and never copied to
// <standalone>/node_modules/. The npm wrapper only installs natives, so the
// standalone install has no fallback for missing pure-JS deps. Bundling makes the
// child self-contained; the natives below are exactly what the wrapper symlinks.
//
// A CJS bundle empties `import.meta`, so any bundled ESM package that finds its
// own files through `import.meta.url` crashes the child the moment it loads, in
// every packaged build, while dev keeps working. esbuild only warns about that;
// the override makes it fail the build. The fix for a package it names is an
// --external below (and a trace in next.config.js), never a downgrade.
const ESBUILD_CHILD = '--bundle --platform=node --target=node24 --format=cjs --tsconfig=tsconfig.json --log-override:empty-import-meta=error';
const CHILD_NATIVE_EXTERNALS = [
  '--external:better-sqlite3',
  '--external:better-sqlite3-multiple-ciphers',
  '--external:sharp',
  '--external:@img/*',
  '--external:node-pty',
  '--external:@napi-rs/canvas',
  '--external:@napi-rs/*',
  // pdfjs-dist is ESM that finds @napi-rs/canvas via createRequire(import.meta.url);
  // a CJS bundle empties import.meta, so it loads from the traced node_modules copy.
  '--external:pdfjs-dist',
  // fontkit 3 is ESM; its unicode-properties dependency reads data.trie through
  // new URL('./data.trie', import.meta.url), so it too loads from node_modules.
  '--external:fontkit',
].join(' ');

const SERVER_EXTERNALS = [
  CHILD_NATIVE_EXTERNALS,
  '--external:next',
  '--external:ws',
  '--external:zod',
  '--external:openai',
  '--external:wawoff2',
].join(' ');

function ensureParent(filePath) {
  const dir = dirname(filePath);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
}

function run(cmd, label) {
  console.log(`==> ${label}`);
  execSync(cmd, { stdio: 'inherit', cwd: PROJECT_ROOT });
}

// server/main.js, so the WebSocket handlers it imports as ../lib/…/ws.js sit
// where the import finds them.
const serverMain = join(TARGET_DIR, 'server', 'main.js');
const wsOut = join(TARGET_DIR, 'lib', 'terminal', 'ws.js');
// Every WebSocket handler server/main.ts lazy-imports needs its own bundle here.
// Miss one and it works in dev and vanishes from the tarball — the failure
// mode is silent, since the upgrade simply falls through to Next.
const realtimeWsOut = join(TARGET_DIR, 'lib', 'realtime', 'ws.js');
const childOut = join(TARGET_DIR, 'lib', 'background-jobs', 'child', 'child-entry.js');
ensureParent(serverMain);
ensureParent(wsOut);
ensureParent(realtimeWsOut);
ensureParent(childOut);

run(
  `npx esbuild server/main.ts ${ESBUILD_SERVER} ${SERVER_EXTERNALS} --external:../lib/terminal/ws.js --external:../lib/realtime/ws.js --outfile="${serverMain}"`,
  'esbuild server/main.ts -> server/main.js (bundled, natives and lent packages external)',
);
run(
  `npx esbuild lib/terminal/ws.ts ${ESBUILD_SERVER} ${SERVER_EXTERNALS} --outfile="${wsOut}"`,
  'esbuild lib/terminal/ws.ts -> lib/terminal/ws.js',
);
run(
  `npx esbuild lib/realtime/ws.ts ${ESBUILD_SERVER} ${SERVER_EXTERNALS} --outfile="${realtimeWsOut}"`,
  'esbuild lib/realtime/ws.ts -> lib/realtime/ws.js',
);
run(
  `npx esbuild lib/background-jobs/child/child-entry.ts ${ESBUILD_CHILD} ${CHILD_NATIVE_EXTERNALS} --outfile="${childOut}"`,
  'esbuild lib/background-jobs/child/child-entry.ts -> child-entry.js (bundled, natives external)',
);

// server.js bootstrap shim sets __NEXT_PRIVATE_STANDALONE_CONFIG so Next's
// loadWebpackHook tolerates the pruned standalone tree, then requires
// server/main.js. Single source at scripts/standalone-server-bootstrap.js.
const bootstrapSrc = join(PROJECT_ROOT, 'scripts', 'standalone-server-bootstrap.js');
const bootstrapDst = join(TARGET_DIR, 'server.js');
copyFileSync(bootstrapSrc, bootstrapDst);
console.log(`==> Copied bootstrap shim -> ${bootstrapDst}`);

console.log('==> Standalone overlay complete');
