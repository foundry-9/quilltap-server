/**
 * The CLI's core: server modules the npm CLI runs as they are.
 *
 * `scripts/build-cli-core.mjs` bundles this entry into
 * `packages/quilltap/lib/cli-core.generated.js`, which the CLI requires
 * lazily. This file holds only `export … from` lines; the modules stay where
 * the server keeps them. Every file the bundle may contain is listed in
 * `inputs.json` beside this one, and both the build script and
 * `__tests__/unit/cli/cli-core-purity.test.ts` fail when what this entry
 * reaches differs from that list. A reached module imports only Node
 * built-ins and other reached modules: no logger (a module that logs takes a
 * `log` argument), no repositories, no instance settings.
 *
 * After changing anything this reaches, run `npm run build:cli-core`.
 *
 * @module cli-core
 */

// Connections: the key, qt_text, each database's SQL functions, the probe.
export {
  LLM_LOGS_CONNECTION,
  MAIN_DATABASE_CONNECTION,
  MOUNT_INDEX_CONNECTION,
  prepareConnection,
} from '@/lib/database/backends/sqlite/prepare-connection';

// Compressed text columns.
export { blobToText, isCompressedTextBlob } from '@/lib/database/text-compression';
