/**
 * `.mts`, not `.ts`: the package is CommonJS (no `"type": "module"`), and Vite
 * reads a `.ts` config there as CommonJS written in ES-module syntax, which it
 * warns its next major will not load. Only a default export, so the file is
 * the same whichever way Vite loads it.
 *
 * Vite builds and serves the server (docs/developer/features/v5-0-server.md
 * §5.7, §5.8). It never touches the pages: those are the Angular app's, which
 * `ng build` and `ng serve` make.
 *
 * **Development** (`server/dev.mts`): one `server` environment whose module
 * runner loads `server/main.ts` in the same process as the listener. A saved
 * change to a route or a `lib/` module is served by the next request: Vite's
 * watcher marks the changed module and its importers stale, and the next
 * import of `server/app.ts` (one per request, in `server/main.ts`) re-runs
 * them. Nothing else is re-run.
 *
 * - `server.hmr` and `server.ws` are **off**, and must stay off. With HMR on,
 *   a change the runner cannot apply in place becomes a "full reload", and the
 *   module runner's full reload clears every module it has loaded and imports
 *   each entry point again (`reimportEntrypoints` in
 *   `node_modules/vite/dist/node/module-runner.js`). The entry point is
 *   `server/main.ts`, so a save would run it a second time: a second
 *   listener, a second start-up. Off, invalidation is lazy and only reaches
 *   what is imported again. `__tests__/unit/config/vite-config.test.ts` holds
 *   this.
 * - Every package in `node_modules` is external to the runner (Vite's default
 *   for a server environment), so native addons and the lent packages load as
 *   Node loads them, and the server shares one copy of each with the plugins.
 * - The watcher skips what is not server source.
 *
 * **Production** (`vite build --app`): two environments, `server`
 * (`server/main.ts` → `dist/server/main.mjs`) and `jobChild`
 * (`lib/background-jobs/child/child-entry.ts` → `dist/server/child-entry.mjs`).
 * ES modules, not minified, with source maps. Everything pure JavaScript is
 * bundled; `server/externals.json` is the one list of what stays external,
 * each with its reason.
 *
 * No Vite-only syntax (`import.meta.glob`, `?raw`, `?url`) may appear in
 * `lib/` or `server/`: Jest, tsx and the CLI's bundles read the same source.
 */

import path from 'node:path';

import type { ConfigEnv, EnvironmentOptions, UserConfig, ViteBuilder } from 'vite';

import externals from './server/externals.json' with { type: 'json' };

/**
 * The repository root: where `npm run dev`, `npm run build` and the tests run
 * from, as every path Quilltap reads assumes.
 */
const ROOT = process.cwd();

/** Where `vite build --app` writes the server and the job child. */
const SERVER_OUT_DIR = 'dist/server';

/** The build's external packages, from `server/externals.json`. */
const EXTERNAL_PACKAGES: readonly string[] = externals.external.map((entry) => entry.name);

/**
 * The top-level directories the dev server's watcher ignores: everything that
 * is not server source. Each is ignored **only at the repository root**: Vite's
 * watcher tests every pattern against absolute paths, so a pattern for
 * `plugins` anywhere in the tree would also hide `lib/plugins/` and `server/routes/v1/plugins/`,
 * and an edit there would never be served. `__tests__/unit/config/vite-config.test.ts`
 * walks `lib/`, `server/` and `migrations/` with Vite's own matcher and fails
 * if any file there is ignored.
 */
const WATCH_IGNORED_DIRS: readonly string[] = [
  '.git',
  'node_modules',
  // Leftovers of the 5.0 port that a checkout may still hold: the donor repository and a Next.js build.
  '.donor',
  '.next',
  '.claude',
  '.cache',
  '.swc',
  '.theme-probe',
  '.standalone-staging',
  'logs',
  'coverage',
  'dist',
  'docs',
  'website',
  '__tests__',
  '__mocks__',
  'public',
  'plugins',
  'packages',
  // The Angular app and its build cache: `ng serve` watches them itself.
  'web',
  '.angular',
];

/** Escapes a path for use inside a glob, as Vite escapes its cache directory. */
function escapeGlobPath(value: string): string {
  return value.replace(/[()[\]{}*?!+@]/g, '\\$&');
}

/** `WATCH_IGNORED_DIRS` as globs anchored to the repository root. */
const WATCH_IGNORED: readonly string[] = WATCH_IGNORED_DIRS.map((dir) => `${escapeGlobPath(ROOT)}/${dir}/**`);

/** The two production entries: environment name, source file and output name. */
const SERVER_ENTRIES = {
  server: { entry: 'server/main.ts', output: 'main' },
  jobChild: { entry: 'lib/background-jobs/child/child-entry.ts', output: 'child-entry' },
} as const;

type EntryName = keyof typeof SERVER_ENTRIES;

/** One server-side environment: the dev runner's, or one of the two builds. */
function serverEnvironment(name: EntryName, serve: boolean): EnvironmentOptions {
  const { entry, output } = SERVER_ENTRIES[name];
  return {
    consumer: 'server',
    // Development: Vite's default, every package external. A build: every
    // package bundled but the listed ones.
    resolve: serve ? {} : { noExternal: true, external: [...EXTERNAL_PACKAGES] },
    build: {
      outDir: SERVER_OUT_DIR,
      // The server builds first and clears the folder; the job child adds to it.
      emptyOutDir: name === 'server',
      ssr: true,
      target: 'node24',
      minify: false,
      sourcemap: true,
      rolldownOptions: {
        input: { [output]: path.join(ROOT, entry) },
        output: {
          format: 'esm',
          entryFileNames: '[name].mjs',
          chunkFileNames: name === 'server' ? 'chunks/[name]-[hash].mjs' : 'child-chunks/[name]-[hash].mjs',
        },
        // A dynamic import of a module something else imports statically is
        // how lib/ keeps load order lazy under tsx and Jest; that it makes no
        // separate chunk is expected.
        checks: { ineffectiveDynamicImport: false },
      },
    },
  };
}

/** Builds the server, then the job child: `vite build --app`. */
async function buildServerAndChild(builder: ViteBuilder): Promise<void> {
  await builder.build(builder.environments.server);
  await builder.build(builder.environments.jobChild);
}

export default function viteConfig({ command }: ConfigEnv): UserConfig {
  const serve = command === 'serve';
  return {
    root: ROOT,
    appType: 'custom',
    clearScreen: false,
    // `.env*` files are loaded by server/load-env.ts, before
    // Vite exists; Vite must not load them a second way.
    envDir: false,
    publicDir: false,
    resolve: { tsconfigPaths: true },
    optimizeDeps: { noDiscovery: true, include: [] },
    server: {
      middlewareMode: true,
      hmr: false,
      ws: false,
      watch: { ignored: [...WATCH_IGNORED] },
    },
    environments: serve
      ? { server: serverEnvironment('server', true) }
      : { server: serverEnvironment('server', false), jobChild: serverEnvironment('jobChild', false) },
    builder: { buildApp: buildServerAndChild },
  };
}
