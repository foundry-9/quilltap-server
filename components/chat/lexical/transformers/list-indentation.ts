/**
 * List indentation normalisation for the Markdown ⇄ Lexical bridge.
 *
 * The code lives in `lib/editor/lexical/list-indentation.ts`, where the
 * Angular editor's Markdown codec reads it too (5.0 port, A7). This file
 * re-exports it for the React editor.
 *
 * @module components/chat/lexical/transformers/list-indentation
 */

export * from '@/lib/editor/lexical/list-indentation'
