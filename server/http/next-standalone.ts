/**
 * What Next's page renderer needs in the standalone tree, until the 5.0
 * port's cutover (spec 4 C3) removes Next. The tarball's bootstrap
 * (`scripts/standalone-server-bootstrap.js`) did this until V5; Next's own
 * generated standalone `server.js` does the same.
 *
 * docs/developer/features/v5-0-server.md §5.8.
 */

import fs from 'node:fs';
import path from 'node:path';

import { toError } from '@/lib/error-utils';
import { logger } from '@/lib/logger';

const log = logger.child({ module: 'server-http-next-standalone' });

/**
 * Hand Next the configuration its build recorded, as Next's generated
 * standalone `server.js` does: `next build` writes it to
 * `.next/required-server-files.json`, and Next reads it from
 * `__NEXT_PRIVATE_STANDALONE_CONFIG` instead of loading `next.config.js`. In
 * the standalone tree that is required: without it Next's config loader
 * reaches for its webpack hook, which `next build` does not trace into the
 * tree, and throws. In a repository build (`npm start` after `npm run build`)
 * the file is there too and holds the same configuration.
 *
 * Production only; development loads `next.config.js` as always. A variable
 * already set is left alone, and with no recorded configuration nothing is
 * set: Next then reports the missing build itself.
 */
export function prepareStandaloneNextConfig(rootDir: string): void {
  if (process.env.__NEXT_PRIVATE_STANDALONE_CONFIG) {
    log.debug('Next standalone configuration already set');
    return;
  }
  const file = path.join(rootDir, '.next', 'required-server-files.json');
  let recorded: { config?: unknown };
  try {
    recorded = JSON.parse(fs.readFileSync(file, 'utf8')) as { config?: unknown };
  } catch (error) {
    log.debug('No recorded Next configuration; Next loads its own', { file, error: toError(error).message });
    return;
  }
  if (recorded.config === undefined) {
    log.warn('The recorded Next build has no configuration in it', { file });
    return;
  }
  process.env.__NEXT_PRIVATE_STANDALONE_CONFIG = JSON.stringify(recorded.config);
  log.debug('Next standalone configuration set from its build', { file });
}
