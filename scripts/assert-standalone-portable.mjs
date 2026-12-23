#!/usr/bin/env node
/**
 * Assert that the shipped server tree is complete and portable.
 *
 * The whole release pipeline rests on one invariant: `build-app` runs ONCE, on
 * one x86-64 Linux runner, and the tree it stages is consumed by every target —
 * Dockerfile.ci copies it into both the amd64 AND arm64 images, and the
 * standalone tarball ships it to macOS, Windows and Linux alike. Each target
 * brings its own native packages (scripts/copy-externals.mjs in Docker; the
 * launcher's or the desktop shell's own on a user's machine).
 *
 * That invariant is not self-enforcing, and breaking it fails LATE and far from
 * the cause. Bug 90: switching the bundler to Turbopack made `next build` copy
 * externalized packages into `.next/node_modules/<pkg>-<contenthash>/`, a
 * directory nobody strips or replaces, so the build host's x86-64
 * `better_sqlite3.node` rode into the arm64 Docker image and into every macOS
 * tarball, shadowing the correct binary. CI went green; the app could not start.
 *
 * The whole tree is walked. Each of these fails:
 *   - a native binary anywhere but in node-pty, which ships its own prebuilds
 *     for macOS and Windows (and, built on Linux, that machine's build);
 *   - a symbolic link, a source map, or a `.env` file;
 *   - a file that names the build machine's folders where Node would follow it
 *     (Next's own output records them as identifiers; there only a `file://`
 *     URL in a server file fails);
 *   - a missing part: the entry files, the server's chunks, what the server
 *     reads from its working directory (APP_FILES), a bundled plugin's main
 *     file, an external of server/externals.json, anything one needs, or a
 *     file one opens for itself (`locates`);
 *   - a package that the server's bundle imports and server/externals.json
 *     does not name.
 *
 * It lists files; scripts/check-standalone-start.mjs starts them.
 *
 * Usage: node scripts/assert-standalone-portable.mjs [treeDir]
 *   treeDir defaults to <projectRoot>/dist/standalone
 */

import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  ANGULAR_APP,
  APP_FILES,
  BUILT_FILES,
  INSTALL_DIR_PREFIX,
  PROJECT_ROOT,
  STANDALONE_DIR,
  assertRecordedClosure,
  closureExternals,
  installedClosure,
  isSourceMap,
  launcherSupplied,
  readExternals,
} from './lib/standalone-tree.mjs';

/** The one package whose native binaries ship in the tree. */
const SHIPS_NATIVES = 'node_modules/node-pty/';

/** Identify a native binary's target from its first bytes, or null if not one. */
export function nativeKind(head) {
  if (head.length < 20) return null;
  // ELF: 0x7F 'E' 'L' 'F', e_machine at 0x12 (little-endian here; these are
  // always LE on the platforms we build for).
  if (head[0] === 0x7f && head[1] === 0x45 && head[2] === 0x4c && head[3] === 0x46) {
    const machine = head.readUInt16LE(0x12);
    const arch = machine === 0x3e ? 'x86-64' : machine === 0xb7 ? 'aarch64' : `machine 0x${machine.toString(16)}`;
    return `Linux ELF (${arch})`;
  }
  // Mach-O (32/64, LE/BE) and universal binaries.
  if ([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe].includes(head.readUInt32BE(0))) return 'Mach-O';
  // PE/COFF: "MZ", and the PE header where offset 0x3c says it is.
  if (head[0] === 0x4d && head[1] === 0x5a && head.length > 0x40) {
    const offset = head.readUInt32LE(0x3c);
    if (head.length > offset + 4 && head.toString('latin1', offset, offset + 4) === 'PE\0\0') return 'Windows PE';
  }
  return null;
}

/** Every entry under `root`, as `{ path, link }` with forward slashes. */
function walk(root, dir = root, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    const path = relative(root, full).split(sep).join('/');
    if (entry.isSymbolicLink()) out.push({ path, link: true });
    else if (entry.isDirectory()) walk(root, full, out);
    else out.push({ path, link: false });
  }
  return out;
}

/** The relative modules and the packages a built module imports. */
export function importsOf(source) {
  const relativeImports = [...source.matchAll(/\b(?:from\s*|import\s*\(?\s*)["'](\.{1,2}\/[^"'\n]+\.mjs)["']/g)].map((m) => m[1]);
  const packages = [
    ...source.matchAll(/^(?:import\s*|(?:import|export)\b[^"'`\n=]*\bfrom\s*)["']((?:@[\w.-]+\/)?[\w-][\w./:-]*)["'];?\s*$/gm),
  ].map((m) => m[1]);
  return { relativeImports, packages };
}

/** Every problem of the tree at `root`; an empty list when it may ship. */
export function findProblems(root) {
  const problems = [];
  const missing = (path, why) => problems.push(`${path} is missing: ${why}`);
  const has = (path) => existsSync(join(root, path));
  const externals = readExternals();
  const entries = walk(root);

  // --- What must not be there -------------------------------------------------
  // The folders a build path could name: this checkout, the one the pages were
  // built in when that was another machine's, and the production install.
  const buildRoots = new Set([PROJECT_ROOT, realpathSync(PROJECT_ROOT)]);
  const recordedConfig = '.next/required-server-files.json';
  if (has(recordedConfig)) buildRoots.add(JSON.parse(readFileSync(join(root, recordedConfig), 'utf8')).appDir);
  // A root such as Docker's `/app` is also an ordinary URL path; only longer ones can be told apart in text.
  const plainNeedles = [...buildRoots].filter((dir) => dir.split(/[\\/]/).filter(Boolean).length > 1);
  const urlNeedles = [...buildRoots].map((dir) => `${pathToFileURL(dir).href}/`);

  for (const { path, link } of entries) {
    if (link) {
      problems.push(`${path} is a symbolic link; the tree must stand on its own`);
      continue;
    }
    if (/(?:^|\/)\.env(?:\.|$)/.test(path)) problems.push(`${path} is an environment file of the build machine`);
    if (isSourceMap(path)) problems.push(`${path} is a source map; the tree ships none`);
    const bytes = readFileSync(join(root, path));
    const kind = nativeKind(bytes) ?? (path.endsWith('.node') ? 'an unrecognized native binary' : null);
    if (kind !== null) {
      if (!path.startsWith(SHIPS_NATIVES)) {
        problems.push(`${path} is a native binary of the build machine (${kind}, ${bytes.length.toLocaleString('en-US')} bytes); it would shadow each platform's own`);
      }
      continue;
    }
    const inNextOutput = path.startsWith('.next/');
    const needles = inNextOutput
      ? path.startsWith('.next/server/') ? urlNeedles : []
      : [...plainNeedles, ...urlNeedles, INSTALL_DIR_PREFIX];
    const named = needles.find((needle) => bytes.includes(needle));
    if (named !== undefined) problems.push(`${path} names a folder of the build machine (${named})`);
  }

  // --- What must be there -----------------------------------------------------
  for (const path of ['server.js', 'package.json', ...BUILT_FILES.serverBundle, ...BUILT_FILES.pages]) {
    if (!has(path)) missing(path, 'the server does not start without it');
  }
  const angularIndex = `${ANGULAR_APP.shipped}/index.html`;
  if (!has(angularIndex)) missing(angularIndex, 'the default UI; the server does not start without it');
  else {
    const page = readFileSync(join(root, angularIndex), 'utf8');
    for (const [, file] of page.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)="([^":]+\.(?:js|css))"/g)) {
      if (!has(`${ANGULAR_APP.shipped}/${file}`)) missing(`${ANGULAR_APP.shipped}/${file}`, `named by ${angularIndex}`);
    }
  }
  for (const { path, readBy, requires = [] } of APP_FILES) {
    if (!has(path)) missing(path, `read by ${readBy}`);
    else if (statSync(join(root, path)).isDirectory() && readdirSync(join(root, path)).length === 0) problems.push(`${path} is empty; it is read by ${readBy}`);
    else for (const file of requires) if (!has(`${path}/${file}`)) missing(`${path}/${file}`, `read by ${readBy}`);
  }

  const pluginManifests = entries.filter(({ path }) => /^plugins\/dist\/[^/]+\/manifest\.json$/.test(path));
  if (pluginManifests.length === 0) missing('plugins/dist/*/manifest.json', 'no bundled plugin ships');
  for (const { path } of pluginManifests) {
    const main = `${dirname(path)}/${JSON.parse(readFileSync(join(root, path), 'utf8')).main ?? 'index.js'}`;
    if (!has(main)) missing(main, `the main file ${path} names`);
  }

  const externalNames = externals.external.map((entry) => entry.name);
  for (const { path } of entries.filter((entry) => /^dist\/server\/.*\.mjs$/.test(entry.path))) {
    const { relativeImports, packages } = importsOf(readFileSync(join(root, path), 'utf8'));
    for (const specifier of new Set(relativeImports)) {
      const target = relative(root, resolve(root, dirname(path), specifier)).split(sep).join('/');
      if (!has(target)) missing(target, `imported by ${path}`);
    }
    for (const specifier of new Set(packages)) {
      if (isBuiltin(specifier) || externalNames.some((name) => specifier === name || specifier.startsWith(`${name}/`))) continue;
      problems.push(`${path} imports ${specifier}, which server/externals.json does not list`);
    }
  }

  const supplied = launcherSupplied(externals);
  try {
    const shipped = installedClosure(root, closureExternals(externals), { skip: supplied });
    // What only a launcher-supplied package needs is supplied with it.
    assertRecordedClosure({ closure: externals.closure.filter((name) => !supplied.includes(name)) }, shipped);
  } catch (error) {
    problems.push(error.message);
  }
  for (const name of externalNames) {
    if (supplied.includes(name)) {
      if (has(`node_modules/${name}`)) problems.push(`node_modules/${name} is in the tree; the launcher supplies it`);
    } else if (!has(`node_modules/${name}/package.json`)) {
      missing(`node_modules/${name}`, 'an external of server/externals.json');
    }
  }
  for (const { name, locates = [] } of externals.external) {
    for (const file of locates) if (!has(`node_modules/${file}`)) missing(`node_modules/${file}`, `${name} opens it at run time`);
  }
  return problems;
}

// Run as a command (the functions are exported for the unit test).
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const root = process.argv[2] ? resolve(process.argv[2]) : STANDALONE_DIR;
  if (!existsSync(root)) {
    console.error(`assert-standalone-portable: directory not found: ${root}`);
    process.exit(1);
  }
  const problems = findProblems(root);
  if (problems.length > 0) {
    console.error('');
    console.error(`❌ The tree at ${root} may not ship:`);
    console.error('');
    for (const problem of problems) console.error(`   - ${problem}`);
    console.error('');
    console.error('   This build ran on ONE platform, but its tree is shipped to every platform:');
    console.error('   Dockerfile.ci copies it into both the amd64 and arm64 images, and the');
    console.error('   standalone tarball goes to macOS, Windows and Linux.');
    console.error('');
    console.error('   A native binary under .next/ most likely means the Next build used Turbopack');
    console.error('   instead of --webpack (bug 90). See https://github.com/foundry-9/quilltap-server/blob/dd200c695d4472ad4a268602b5a57e16dd09ca0d/docs/developer/bugs/fixed/bug-90-turbopack-smuggles-build-host-natives.md');
    console.error('');
    process.exit(1);
  }
  console.log(`✅ The tree is complete and portable (${root})`);
}
