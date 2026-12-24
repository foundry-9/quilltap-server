/**
 * Loads the `.env*` files into `process.env` before anything reads it: the
 * first import of `server/main.ts`.
 *
 * Modules such as `lib/logger.ts` read `LOG_OUTPUT` and `LOG_LEVEL` when they
 * load, so without this the server would start on the defaults and ignore a
 * checkout's `.env.local`.
 *
 * The loader is `loadEnvConfig` from `@next/env`, a package of its own that
 * needs nothing of Next.js; its precedence is the one checkouts have always
 * had: `.env.<mode>.local`, `.env.local` (not in test), `.env.<mode>`, `.env`, where
 * the mode is `development` unless `NODE_ENV` is `production` (or `test`). A
 * variable already in the real environment is never replaced, so a launcher
 * that sets the values (the desktop shell, Docker, the CLI) sees no change.
 *
 * It runs before the logger exists, so it logs nothing itself;
 * `server/main.ts` logs `loadedEnvFiles` once the logger is up.
 */

import * as nextEnvModule from '@next/env';

/**
 * `@next/env` is a CommonJS bundle that marks itself `__esModule` and whose
 * named exports Node cannot detect. Under Vite's module runner, which loads it
 * from node_modules as an ES module, its namespace holds only `default` (the
 * CommonJS exports); under tsx, Jest and the bundle the namespace holds
 * `loadEnvConfig` itself, and a default import would find nothing.
 */
const nextEnv: typeof nextEnvModule =
  'loadEnvConfig' in nextEnvModule && typeof nextEnvModule.loadEnvConfig === 'function'
    ? nextEnvModule
    : (nextEnvModule as unknown as { default: typeof nextEnvModule }).default;
const { loadEnvConfig } = nextEnv;

/** The env files this process loaded, relative to its working directory. */
export const loadedEnvFiles: readonly string[] = loadEnvConfig(
  process.cwd(),
  process.env.NODE_ENV !== 'production',
).loadedEnvFiles.map((file) => file.path);
