/**
 * Loads the `.env*` files into `process.env` before anything reads it: the
 * first import of `server/main.ts`.
 *
 * Next loads them itself when `next()` is called, but `server/main.ts` and
 * every API route it serves import `lib/` first, and modules such as
 * `lib/logger.ts` read `LOG_OUTPUT` and `LOG_LEVEL` when they load. Without
 * this, the server's copy of `lib/` would start on the defaults and ignore a
 * checkout's `.env.local`.
 *
 * The same loader and precedence Next uses (`loadEnvConfig` from `@next/env`):
 * `.env.<mode>.local`, `.env.local` (not in test), `.env.<mode>`, `.env`, where
 * the mode is `development` unless `NODE_ENV` is `production` (or `test`). A
 * variable already in the real environment is never replaced, so a launcher
 * that sets the values (the desktop shell, Docker, the CLI) sees no change.
 * Next's own later call finds the files loaded (`__NEXT_PROCESSED_ENV`) and
 * adds nothing.
 *
 * It runs before the logger exists, so it logs nothing itself;
 * `server/main.ts` logs `loadedEnvFiles` once the logger is up.
 */

import { loadEnvConfig } from '@next/env';

/** The env files this process loaded, relative to its working directory. */
export const loadedEnvFiles: readonly string[] = loadEnvConfig(
  process.cwd(),
  process.env.NODE_ENV !== 'production',
).loadedEnvFiles.map((file) => file.path);
