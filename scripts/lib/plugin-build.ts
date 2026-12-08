/**
 * The build of the bundled plugins (`plugins/dist/qtap-plugin-*`).
 *
 * This module owns every esbuild and TypeScript option for bundled plugins.
 * `scripts/build-plugins.ts` is its command line (`npm run build:plugins`,
 * `--check`, `--only <dir>…`). One run:
 *
 * 1. finds every `plugins/dist/qtap-plugin-*` directory with `manifest.json`
 *    and `index.ts`;
 * 2. refuses to run while any `plugins/dist/*\/node_modules` exists, because
 *    esbuild resolves from the importing file's directory first and a stale
 *    per-plugin tree would silently win over the root's packages;
 * 3. type-checks every plugin at once (`tsc -p plugins/tsconfig.json`);
 * 4. stamps each manifest's `version` with the host's `X.Y.Z`, and a
 *    contract-1 plugin's with the contract and SDK version (`stampManifest`);
 * 5. bundles every plugin of one SDK mode in one esbuild call, from the root
 *    `node_modules`;
 * 6. guards each plugin's own imports (see `importGuardPlugin`);
 * 7. writes the bundles and manifests, or with `check` compares them with the
 *    tree and writes nothing.
 *
 * SDK modes (refactor-4-17-first-party-plugins.md §5.1). A plugin's mode is
 * read from its sources' imports, type-only ones included:
 *
 * - **contract 1**: the plugin imports `@quilltap/plugin-sdk` (or a subpath).
 *   The contract's `HOST_PROVIDED_MODULES` are external, so nothing of the SDK
 *   is bundled: the host lends its copy at load. The manifest is stamped with
 *   `stampManifest`.
 * - **legacy**: the plugin imports `@quilltap/plugin-types` or
 *   `@quilltap/plugin-utils` (or neither). Those names (and their subpaths)
 *   are bundled from their frozen in-tree sources under `packages/`, the same
 *   mapping `jest.config.ts` and `plugins/tsconfig.json` use; the externals
 *   are the modules the host lent to contract-0 plugins. Goes when the last
 *   plugin moves (spec Phase 10).
 *
 * A plugin that imports names of both is refused.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import * as esbuild from 'esbuild';
import ts from 'typescript';
import { HOST_PROVIDED_MODULES, isHostProvidedModule } from '../../packages/plugin-sdk/src/contract/host-provided';
import { stampManifest } from '../../packages/plugin-sdk/src/contract/version';

/** The repository root. */
export const REPO_ROOT = resolve(__dirname, '..', '..');

/** Bundled plugins live here, relative to the repository root. */
export const PLUGINS_DIST = 'plugins/dist';

/** The one TypeScript configuration for bundled plugins. */
export const PLUGIN_TSCONFIG = 'plugins/tsconfig.json';

/** A bundled plugin's directory name starts with this. */
const PLUGIN_DIR_PREFIX = 'qtap-plugin-';

/**
 * Modules the host lent to contract-0 plugins, left as `require()` calls in a
 * legacy-mode bundle.
 */
export const LEGACY_EXTERNALS: readonly string[] = [
  'react',
  'react-dom',
  'react/jsx-runtime',
  'react/jsx-dev-runtime',
  'next',
  'next-auth',
  'zod',
];

/**
 * The legacy SDK names and the frozen sources they compile from, relative to
 * the repository root. A subpath (`@quilltap/plugin-utils/tools`) maps to the
 * same subpath under the source directory.
 */
export const LEGACY_SDK_SOURCES: Readonly<Record<string, string>> = {
  '@quilltap/plugin-types': 'packages/plugin-types/src',
  '@quilltap/plugin-utils': 'packages/plugin-utils/src',
};

/** The plugin SDK's package name; a plugin that imports it (or a subpath) is contract 1. */
export const SDK_PACKAGE = '@quilltap/plugin-sdk';

/**
 * Modules left as `require()` calls in a contract-1 bundle: the contract's
 * `HOST_PROVIDED_MODULES`. `zod` covers its subpaths (`zod/v4`).
 */
export const CONTRACT_EXTERNALS: readonly string[] = [...HOST_PROVIDED_MODULES];

/** How a plugin is built: against the contract-1 SDK the host lends, or the frozen legacy packages. */
export type SdkMode = 'contract' | 'legacy';

/**
 * Third-party packages a plugin's own source may import, by plugin directory.
 * Each is a root `dependencies` or `devDependencies` entry (a test holds this),
 * and esbuild inlines it into that plugin's bundle.
 *
 * DeepSeek, NanoGPT, OpenAI-compatible and Z.AI are not listed: since spec 2
 * Phase 9 they reach `openai` only through the lent
 * `@quilltap/plugin-sdk/openai-compatible` (`openAIClient` and the base
 * class) and import it for types only, which esbuild erases before this
 * guard sees an import; a value import of `openai` from them fails the build.
 */
export const VENDOR_PACKAGES: Readonly<Record<string, readonly string[]>> = {
  'qtap-plugin-anthropic': ['@anthropic-ai/sdk'],
  'qtap-plugin-google': ['@google/genai'],
  'qtap-plugin-grok': ['openai'],
  'qtap-plugin-openai': ['openai'],
  'qtap-plugin-mcp': ['@modelcontextprotocol/sdk'],
  'qtap-plugin-curl': ['html-to-text'],
};

/**
 * Plugins the host imports directly, without the plugin loader and so without
 * the lending resolver. Their bundles must not require the SDK at run time.
 */
export const HOST_IMPORTED_PLUGINS: readonly string[] = ['qtap-plugin-builtin-embeddings'];

/** What a host-imported plugin's bundle must never contain. */
const SDK_RUNTIME_REQUIRE = 'require("@quilltap/plugin-sdk';

/** The esbuild options every bundled plugin shares, carried over from the per-plugin configs. */
const SHARED_BUILD_OPTIONS = {
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'cjs',
  treeShaking: true,
  minify: false,
  sourcemap: false,
} as const satisfies esbuild.BuildOptions;

export interface BundledPlugin {
  /** Directory name under `plugins/dist`, e.g. `qtap-plugin-openai`. */
  dir: string;
  /** Absolute path of the directory. */
  path: string;
}

export interface PluginBuildOptions {
  /** Compare with the tree and write nothing. */
  check?: boolean;
  /** Build only these plugin directories. Every plugin is still type-checked. */
  only?: readonly string[];
  /** Repository root; tests point this at a scratch tree. */
  root?: string;
  /** Skip the type-check (tests that exercise the bundling alone). */
  skipTypecheck?: boolean;
  /** Progress lines; defaults to console.log. */
  log?: (line: string) => void;
}

export interface PluginBuildResult {
  plugins: string[];
  /** Files written (build) or found different from the tree (check), relative to the root. */
  changed: string[];
}

/** A build that could not run or did not pass. The message says why. */
export class PluginBuildError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PluginBuildError';
  }
}

/** Every bundled plugin: `plugins/dist/qtap-plugin-*` with `manifest.json` and `index.ts`. */
export function discoverBundledPlugins(root: string = REPO_ROOT): BundledPlugin[] {
  const distDir = join(root, PLUGINS_DIST);
  if (!existsSync(distDir)) return [];
  return readdirSync(distDir)
    .filter((entry) => entry.startsWith(PLUGIN_DIR_PREFIX))
    .map((entry) => ({ dir: entry, path: join(distDir, entry) }))
    .filter(
      (plugin) =>
        statSync(plugin.path).isDirectory() &&
        existsSync(join(plugin.path, 'manifest.json')) &&
        existsSync(join(plugin.path, 'index.ts')),
    )
    .sort((a, b) => a.dir.localeCompare(b.dir));
}

/** Every `node_modules` directory inside `plugins/dist/*`, relative to the root. */
export function findStalePluginModules(root: string = REPO_ROOT): string[] {
  const distDir = join(root, PLUGINS_DIST);
  if (!existsSync(distDir)) return [];
  return readdirSync(distDir)
    .map((entry) => join(PLUGINS_DIST, entry, 'node_modules'))
    .filter((candidate) => existsSync(join(root, candidate)))
    .sort();
}

/** Throws when any `plugins/dist/*\/node_modules` exists, naming the command that removes them. */
export function assertNoPluginModules(root: string = REPO_ROOT): void {
  const stale = findStalePluginModules(root);
  if (stale.length === 0) return;
  throw new PluginBuildError(
    [
      'Refusing to build: per-plugin node_modules exist, and esbuild would resolve from them instead of the root:',
      ...stale.map((dir) => `  ${dir}`),
      'Remove them with: rm -rf plugins/dist/*/node_modules',
    ].join('\n'),
  );
}

/** The host's version without its prerelease suffix: `4.17.0-dev.42` gives `4.17.0`. */
export function hostPluginVersion(root: string = REPO_ROOT): string {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf-8')) as { version?: string };
  const match = /^(\d+\.\d+\.\d+)/.exec(pkg.version ?? '');
  if (!match) {
    throw new PluginBuildError(`The root package.json version "${pkg.version}" does not start with X.Y.Z.`);
  }
  return match[1];
}

/**
 * A manifest's text with `version` set to the host's, in the committed format.
 * A contract-1 plugin's manifest also gets `contract` and `sdkVersion` from
 * the SDK's `stampManifest`.
 */
export function stampManifestText(manifestText: string, version: string, mode: SdkMode = 'legacy'): string {
  const parsed = JSON.parse(manifestText) as Record<string, unknown>;
  parsed.version = version;
  const manifest = mode === 'contract' ? stampManifest(parsed) : parsed;
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

/** Every module specifier a TypeScript source names (imports, exports, `require`, `import()`), type-only ones included. */
export function importedSpecifiers(sourceText: string): string[] {
  return ts.preProcessFile(sourceText, true, true).importedFiles.map((file) => file.fileName);
}

/**
 * A plugin's SDK mode, from the imports of its sources (`*.ts` one level
 * deep). Throws when it imports both the SDK and a legacy package.
 */
export function pluginSdkMode(plugin: BundledPlugin): SdkMode {
  let contract: string | undefined;
  let legacy: string | undefined;
  for (const entry of readdirSync(plugin.path).sort()) {
    if (!entry.endsWith('.ts') || entry.endsWith('.d.ts')) continue;
    for (const specifier of importedSpecifiers(readFileSync(join(plugin.path, entry), 'utf-8'))) {
      if (!isBareSpecifier(specifier)) continue;
      const name = packageNameOf(specifier);
      if (name === SDK_PACKAGE) contract ??= `${entry} imports "${specifier}"`;
      else if (name in LEGACY_SDK_SOURCES) legacy ??= `${entry} imports "${specifier}"`;
    }
  }
  if (contract && legacy) {
    throw new PluginBuildError(
      `${plugin.dir} mixes the plugin SDK and the legacy packages (${contract}; ${legacy}). Import @quilltap/plugin-sdk names only.`,
    );
  }
  return contract ? 'contract' : 'legacy';
}

/** Type-checks every bundled plugin at once. Throws with tsc's output on any error. */
export function typecheckBundledPlugins(root: string = REPO_ROOT): void {
  const tsc = require.resolve('typescript/bin/tsc', { paths: [root] });
  const result = spawnSync(process.execPath, [tsc, '-p', PLUGIN_TSCONFIG], { cwd: root, encoding: 'utf-8' });
  if (result.error) {
    throw new PluginBuildError(`Could not run tsc: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const output = [result.stdout, result.stderr].filter(Boolean).join('\n').trim();
    throw new PluginBuildError(`Plugin type-check failed (tsc -p ${PLUGIN_TSCONFIG}):\n${output}`);
  }
}

/** The package a bare specifier names: `openai/resources` gives `openai`, `@a/b/c` gives `@a/b`. */
export function packageNameOf(specifier: string): string {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

function isBareSpecifier(specifier: string): boolean {
  return !specifier.startsWith('.') && !isAbsolute(specifier);
}

function isNodeBuiltin(specifier: string): boolean {
  return specifier.startsWith('node:') || builtinModules.includes(specifier);
}

function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/**
 * Why a plugin's own import is refused, or null when it is allowed. A bare
 * import must be a Node built-in, a package `VENDOR_PACKAGES` lists for that
 * plugin, or what the plugin's SDK mode provides: in contract-1 mode one of
 * the contract's `HOST_PROVIDED_MODULES` (never `/testing`); in legacy mode a
 * module the host lent to contract-0 plugins or a legacy SDK name. A relative
 * import must stay inside the plugin's directory.
 */
export function checkPluginImport(
  pluginDir: string,
  specifier: string,
  importerDir: string,
  pluginPath: string,
  mode: SdkMode = 'legacy',
): string | null {
  if (!isBareSpecifier(specifier)) {
    const target = resolve(importerDir, specifier);
    if (isInside(pluginPath, target)) return null;
    return `${pluginDir} imports "${specifier}", which is outside its own directory.`;
  }
  if (isNodeBuiltin(specifier)) return null;
  const name = packageNameOf(specifier);
  if ((VENDOR_PACKAGES[pluginDir] ?? []).includes(name)) return null;
  if (mode === 'contract') {
    if (isHostProvidedModule(specifier)) return null;
    return `${pluginDir} imports "${specifier}", which is not a module the host provides (HOST_PROVIDED_MODULES) or a package listed for it in VENDOR_PACKAGES (scripts/lib/plugin-build.ts).`;
  }
  if (LEGACY_EXTERNALS.some((external) => packageNameOf(external) === name)) return null;
  if (name in LEGACY_SDK_SOURCES) return null;
  return `${pluginDir} imports "${specifier}", which is not a host-provided module, an SDK name, or a package listed for it in VENDOR_PACKAGES (scripts/lib/plugin-build.ts).`;
}

/**
 * The esbuild plugin that guards imports. Only imports made by a plugin's own
 * source are checked; imports made by SDK or vendor code are not. A bare
 * import made by the in-tree SDK sources is resolved from the repository
 * root, so a `packages/*\/node_modules` left by a package's own development
 * install never changes a bundle.
 */
export function importGuardPlugin(root: string, mode: SdkMode = 'legacy'): esbuild.Plugin {
  const distDir = join(root, PLUGINS_DIST);
  const packagesDir = join(root, 'packages');
  return {
    name: 'quilltap-plugin-import-guard',
    setup(build) {
      build.onResolve({ filter: /.*/ }, async (args) => {
        if (args.kind === 'entry-point' || !args.importer) return undefined;
        if (args.pluginData === 'resolved-from-root') return undefined;

        if (isInside(distDir, args.importer)) {
          const pluginDir = relative(distDir, args.importer).split(/[\\/]/)[0];
          const refusal = checkPluginImport(pluginDir, args.path, args.resolveDir, join(distDir, pluginDir), mode);
          return refusal ? { errors: [{ text: refusal }] } : undefined;
        }

        if (isBareSpecifier(args.path) && isInside(packagesDir, args.importer)) {
          const result = await build.resolve(args.path, {
            kind: args.kind,
            importer: args.importer,
            resolveDir: root,
            pluginData: 'resolved-from-root',
          });
          if (result.errors.length > 0) return { errors: result.errors };
          return {
            path: result.path,
            external: result.external,
            namespace: result.namespace,
            suffix: result.suffix,
            sideEffects: result.sideEffects,
          };
        }

        return undefined;
      });
    },
  };
}

/**
 * Serves each bundled plugin's `manifest.json` to esbuild already stamped, so
 * a plugin that imports its own manifest (Z.AI does) carries the version the
 * build writes beside it, in a build and in a check alike.
 */
export function manifestStampPlugin(root: string, version: string, mode: SdkMode = 'legacy'): esbuild.Plugin {
  const distDir = join(root, PLUGINS_DIST);
  return {
    name: 'quilltap-plugin-manifest-stamp',
    setup(build) {
      build.onLoad({ filter: /[\\/]manifest\.json$/ }, (args) => {
        if (relative(distDir, dirname(args.path)).split(/[\\/]/).length !== 1 || !isInside(distDir, args.path)) {
          return undefined;
        }
        return { contents: stampManifestText(readFileSync(args.path, 'utf-8'), version, mode), loader: 'json' };
      });
    },
  };
}

/**
 * The esbuild options for one build of the given plugins in one SDK mode.
 *
 * Legacy mode aliases the legacy SDK names to their frozen sources and leaves
 * `LEGACY_EXTERNALS` external; contract-1 mode leaves `CONTRACT_EXTERNALS`
 * external and bundles nothing of the SDK.
 *
 * No `tsconfig` option: esbuild applies a tsconfig it is handed to every file
 * in the bundle, vendor code in `node_modules` included, and `strict` there
 * means `alwaysStrict`, which prepends "use strict" to third-party CommonJS
 * modules written for sloppy mode. Left to find its own, esbuild reads
 * `plugins/tsconfig.json` for plugin sources, each frozen package's own
 * tsconfig for the SDK sources (both with assignment semantics for class
 * fields), and none for `node_modules`: what the per-plugin builds did.
 */
export function pluginBuildOptions(
  plugins: readonly BundledPlugin[],
  root: string,
  version: string,
  mode: SdkMode,
): esbuild.BuildOptions {
  const modeOptions: esbuild.BuildOptions =
    mode === 'contract'
      ? { external: [...CONTRACT_EXTERNALS] }
      : {
          alias: Object.fromEntries(
            Object.entries(LEGACY_SDK_SOURCES).map(([name, source]) => [name, `./${source}`]),
          ),
          external: [...LEGACY_EXTERNALS],
        };
  return {
    ...SHARED_BUILD_OPTIONS,
    absWorkingDir: root,
    entryPoints: plugins.map((plugin) => ({
      in: `${PLUGINS_DIST}/${plugin.dir}/index.ts`,
      out: `${plugin.dir}/index`,
    })),
    outdir: PLUGINS_DIST,
    ...modeOptions,
    plugins: [importGuardPlugin(root, mode), manifestStampPlugin(root, version, mode)],
    write: false,
    logLevel: 'silent',
  };
}

function formatMessages(messages: readonly esbuild.Message[]): string {
  return messages
    .map((message) => {
      const where = message.location
        ? `${message.location.file}:${message.location.line}:${message.location.column}: `
        : '';
      return `  ${where}${message.text}`;
    })
    .join('\n');
}

/** Bundles the given plugins, all of one SDK mode, in memory. Returns each output's root-relative path and text. */
export async function bundlePlugins(
  plugins: readonly BundledPlugin[],
  root: string,
  version: string,
  mode: SdkMode,
): Promise<Map<string, string>> {
  const outputs = new Map<string, string>();
  if (plugins.length === 0) return outputs;
  let result: esbuild.BuildResult<{ write: false }>;
  try {
    result = (await esbuild.build(pluginBuildOptions(plugins, root, version, mode))) as esbuild.BuildResult<{ write: false }>;
  } catch (error) {
    const failure = error as Partial<esbuild.BuildFailure>;
    if (Array.isArray(failure.errors) && failure.errors.length > 0) {
      throw new PluginBuildError(`Plugin bundling failed:\n${formatMessages(failure.errors)}`);
    }
    throw error;
  }
  if (result.warnings.length > 0) {
    console.warn(`Plugin bundling warnings:\n${formatMessages(result.warnings)}`);
  }
  for (const file of result.outputFiles) {
    outputs.set(relative(root, file.path).split(/[\\/]/).join('/'), file.text);
  }
  return outputs;
}

/** Throws when a host-imported plugin's bundle requires the SDK at run time. */
export function assertHostImportedBundles(outputs: ReadonlyMap<string, string>): void {
  for (const dir of HOST_IMPORTED_PLUGINS) {
    const text = outputs.get(`${PLUGINS_DIST}/${dir}/index.js`);
    if (text?.includes(SDK_RUNTIME_REQUIRE)) {
      throw new PluginBuildError(
        `${dir} is imported by the host without the lending resolver, so its bundle must not contain ${SDK_RUNTIME_REQUIRE}. Keep its SDK imports type-only.`,
      );
    }
  }
}

/**
 * Builds the bundled plugins, or with `check` compares what a build would
 * write with the tree. Throws a `PluginBuildError` when the build cannot run
 * or fails. In check mode the result's `changed` lists every stale file.
 */
export async function buildBundledPlugins(options: PluginBuildOptions = {}): Promise<PluginBuildResult> {
  // esbuild reports real paths, so compare against the real root (macOS /var is /private/var).
  const root = realpathSync(options.root ?? REPO_ROOT);
  const log = options.log ?? ((line: string) => console.log(line));

  const all = discoverBundledPlugins(root);
  let plugins = all;
  if (options.only && options.only.length > 0) {
    const known = new Set(all.map((plugin) => plugin.dir));
    const unknown = options.only.filter((dir) => !known.has(dir));
    if (unknown.length > 0) {
      throw new PluginBuildError(`No bundled plugin named: ${unknown.join(', ')}`);
    }
    const wanted = new Set(options.only);
    plugins = all.filter((plugin) => wanted.has(plugin.dir));
  }

  assertNoPluginModules(root);

  if (!options.skipTypecheck) {
    log(`Type-checking ${all.length} bundled plugin(s) (tsc -p ${PLUGIN_TSCONFIG})…`);
    typecheckBundledPlugins(root);
  }

  const version = hostPluginVersion(root);
  const byMode: Record<SdkMode, BundledPlugin[]> = { contract: [], legacy: [] };
  const expected = new Map<string, string>();
  for (const plugin of plugins) {
    const mode = pluginSdkMode(plugin);
    byMode[mode].push(plugin);
    const manifestPath = `${PLUGINS_DIST}/${plugin.dir}/manifest.json`;
    expected.set(manifestPath, stampManifestText(readFileSync(join(root, manifestPath), 'utf-8'), version, mode));
  }

  for (const mode of ['contract', 'legacy'] as const) {
    if (byMode[mode].length === 0) continue;
    log(`Bundling ${byMode[mode].length} plugin(s) (${mode === 'contract' ? 'contract-1' : 'legacy'} SDK mode)…`);
    const bundles = await bundlePlugins(byMode[mode], root, version, mode);
    assertHostImportedBundles(bundles);
    for (const [file, text] of bundles) expected.set(file, text);
  }

  const changed: string[] = [];
  for (const [file, text] of expected) {
    const absolute = join(root, file);
    const current = existsSync(absolute) ? readFileSync(absolute, 'utf-8') : null;
    if (current === text) continue;
    changed.push(file);
    if (!options.check) {
      if (!existsSync(dirname(absolute))) {
        throw new PluginBuildError(`Missing plugin directory for ${file}`);
      }
      writeFileSync(absolute, text, 'utf-8');
    }
  }
  changed.sort();

  return { plugins: plugins.map((plugin) => plugin.dir), changed };
}
