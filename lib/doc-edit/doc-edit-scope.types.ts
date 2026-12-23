/**
 * The scope a document path is read in.
 *
 * A type only, and no import from server code: `qtap-uri.ts` is read by the
 * browser (5.0 port), and a type import of `path-resolver.ts` would put the
 * whole server behind it into the browser's type-check. `path-resolver.ts`
 * re-exports it, so server code goes on importing it from there.
 *
 * @module lib/doc-edit/doc-edit-scope.types
 */

export type DocEditScope = 'document_store' | 'project' | 'general';
