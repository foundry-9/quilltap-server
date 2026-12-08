/**
 * Shared machinery for the CLI's generated bundles: server source compiled
 * with esbuild into one CommonJS file under packages/quilltap/lib/, committed
 * and never edited by hand.
 *
 * Used by scripts/build-cli-core.mjs (lib/cli-core/ → cli-core.generated.js)
 * and scripts/build-cli-theme-engine.mjs (→ theme-engine.generated.js). Each
 * script names its entry, its externals and its header; this module resolves
 * `@/…` to the repository root, runs esbuild with the options every CLI
 * bundle shares, and writes the file or, with `--check`, fails when the
 * committed file differs.
 */

import { build } from 'esbuild';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/**
 * The esbuild plugin that resolves `@/…` against the repository root.
 * `replace` maps a module (repo-relative, no extension, e.g. `lib/logger`) to
 * a file used in its place; both `@/lib/logger` and a relative path that
 * lands on it are redirected.
 */
export function quilltapPathsPlugin({ replace = {} } = {}) {
  const redirects = Object.entries(replace).map(([module, target]) => ({
    alias: `@/${module}`,
    absolute: path.join(ROOT, module),
    basename: path.posix.basename(module),
    target,
  }));
  return {
    name: 'quilltap-paths',
    setup(b) {
      for (const { alias, absolute, basename, target } of redirects) {
        const escaped = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        b.onResolve({ filter: new RegExp(`^${escaped(alias)}$`) }, () => ({ path: target }));
        b.onResolve({ filter: new RegExp(`(^|/)${escaped(basename)}$`) }, (args) =>
          path.resolve(args.resolveDir, args.path) === absolute ? { path: target } : undefined
        );
      }
      b.onResolve({ filter: /^@\// }, async (args) =>
        b.resolve(`./${args.path.slice(2)}`, { resolveDir: ROOT, kind: args.kind })
      );
    },
  };
}

/**
 * Bundle `entry` (repo-relative) for the CLI. Returns the bundled text and the
 * repo-relative paths of every file esbuild read into it, sorted.
 */
export async function bundleForCli({ entry, external = [], replace = {} }) {
  const result = await build({
    entryPoints: [path.join(ROOT, entry)],
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'cjs',
    external,
    plugins: [quilltapPathsPlugin({ replace })],
    write: false,
    metafile: true,
    legalComments: 'none',
    minify: true,
    keepNames: true,
    logLevel: 'warning',
    absWorkingDir: ROOT,
    charset: 'utf8',
  });
  const inputs = Object.keys(result.metafile.inputs)
    .map((p) => p.split(path.sep).join('/'))
    .sort();
  return { text: result.outputFiles[0].text, inputs };
}

/** The first lines of every generated bundle. */
export function generatedHeader(lines) {
  return ['// GENERATED FILE — DO NOT EDIT BY HAND.', ...lines].map((l) => `${l}\n`).join('');
}

/**
 * Write `content` to `out` (repo-relative), or with `check` exit 1 when the
 * committed file is missing or differs. `name` prefixes the messages and
 * `command` is what regenerates the file.
 */
export function writeOrCheck({ out, content, check, name, command, summary }) {
  const outPath = path.join(ROOT, out);
  if (check) {
    const committed = existsSync(outPath) ? readFileSync(outPath, 'utf8') : null;
    if (committed !== content) {
      console.error(`${name}: ${out} is ${committed === null ? 'missing' : 'stale'}: run \`${command}\`.`);
      process.exit(1);
    }
    console.log(`${name}: ${out} is current.`);
  } else {
    writeFileSync(outPath, content, 'utf8');
    console.log(`Wrote ${out} (${summary ?? `${Math.round(content.length / 1024)} KB`})`);
  }
}
