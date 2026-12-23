'use client'

/**
 * Shared typeahead shell — types.
 *
 * Tier C. This shell is deliberately generic: it was built for the emoji
 * typeahead (Layer 2.0e) because emoji is its cheapest consumer, and Layer 2's
 * `@` / `#` / `/` plugins are meant to consume it unchanged. See
 * `docs/developer/features/complete/composer-typeahead.md`.
 *
 * @module components/chat/lexical/typeahead/types
 */

import type { ReactNode } from 'react'

import type { TypeaheadRow as SharedTypeaheadRow } from '@/lib/ui/typeahead'

/**
 * One rendered row in a typeahead menu. The shape lives in `lib/ui/typeahead.ts`,
 * which the Angular menu shares (5.0 port); here the glyph is any node.
 */
export type TypeaheadRow = SharedTypeaheadRow<ReactNode>

// Moved to `lib/editor/lexical/typeahead-shell.ts`, which the Angular editor shares (5.0 port, A7).
export type { TypeaheadInsertOptions } from '@/lib/editor/lexical/typeahead-shell'
