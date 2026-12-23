/**
 * Shared code-context guard for composer typing aids.
 *
 * The code lives in `lib/editor/lexical/code-context.ts`, where the Angular
 * editor's plugins read it too (5.0 port, A7). This file re-exports it for the
 * React editor.
 *
 * @module components/chat/lexical/utils/code-context
 */

export * from '@/lib/editor/lexical/code-context'
