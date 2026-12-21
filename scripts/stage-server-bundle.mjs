#!/usr/bin/env node
// Copies the server bundle into a standalone tree: `dist/server/` (what
// `vite build --app` writes: the server, `main.mjs`, and the job child,
// `child-entry.mjs`) to `<target>/dist/server/`, and the bootstrap
// (`scripts/standalone-server-bootstrap.js`) to `<target>/server.js`, over the
// one Next generated. It builds nothing: run `npm run build:server` first.
//
// One place that lays the server into a tree, used by:
//   - Dockerfile                                     (local docker build)
//   - .github/workflows/release.yml :: build-app     (published images)
//   - scripts/build-standalone-tarball.mjs           (npx quilltap / the shell)
//
// Plain .mjs with Node built-ins only: the release workflow's tarball job
// never installs the project's dependencies.
//
// Usage: node scripts/stage-server-bundle.mjs [targetDir]
//   targetDir defaults to <projectRoot>/.next/standalone
import { copyFileSync, cpSync, existsSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE_DIR = join(PROJECT_ROOT, 'dist', 'server');
const BOOTSTRAP = join(PROJECT_ROOT, 'scripts', 'standalone-server-bootstrap.js');

const TARGET_DIR = process.argv[2] ? resolve(process.argv[2]) : join(PROJECT_ROOT, '.next', 'standalone');

if (!existsSync(TARGET_DIR)) {
  console.error(`stage-server-bundle: target directory not found: ${TARGET_DIR}`);
  process.exit(1);
}
for (const entry of ['main.mjs', 'child-entry.mjs']) {
  if (!existsSync(join(BUNDLE_DIR, entry))) {
    console.error(`stage-server-bundle: ${join('dist', 'server', entry)} not found. Run \`npm run build:server\` first.`);
    process.exit(1);
  }
}

const bundleDest = join(TARGET_DIR, 'dist', 'server');
rmSync(bundleDest, { recursive: true, force: true });
cpSync(BUNDLE_DIR, bundleDest, { recursive: true });
console.log(`==> Copied dist/server -> ${bundleDest}`);

copyFileSync(BOOTSTRAP, join(TARGET_DIR, 'server.js'));
console.log(`==> Copied the bootstrap -> ${join(TARGET_DIR, 'server.js')}`);
