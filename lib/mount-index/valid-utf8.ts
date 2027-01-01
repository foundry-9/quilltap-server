/**
 * Whether bytes are text that Quilltap can read and write back unchanged.
 *
 * Server modules import it from `path-utils.ts`. It is a module of its own so
 * that the CLI, which reads a folder store's files itself, can run it from its
 * core bundle (`lib/cli-core/index.ts`). Pure.
 *
 * @module mount-index/valid-utf8
 */

/**
 * True when `bytes` round-trips through UTF-8 unchanged. A database store
 * holds text-native content as a string, so only such bytes can be stored as
 * a document and come back verbatim.
 */
export function isValidUtf8(bytes: Buffer): boolean {
  return Buffer.compare(Buffer.from(bytes.toString('utf-8'), 'utf-8'), bytes) === 0;
}
