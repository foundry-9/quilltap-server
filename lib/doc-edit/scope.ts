/**
 * The scope a document tool or a `qtap://` address works in.
 *
 * In a file of its own so that the address parser (`qtap-uri.ts`), which the
 * browser's editors use, does not bring the server's path resolver into their
 * program for the sake of one type. `path-resolver.ts` re-exports it.
 */
export type DocEditScope = 'document_store' | 'project' | 'general';
