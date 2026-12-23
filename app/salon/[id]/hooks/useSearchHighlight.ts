'use client'

import { useEffect, type RefObject } from 'react'
import { paintSearchHighlight } from '@/lib/ui/salon/search-highlight'

// The painter moved to `lib/ui/salon/search-highlight.ts`, which the Angular Salon shares (5.0 port).
export { CONVERSATION_SEARCH_HIGHLIGHT } from '@/lib/ui/salon/search-highlight'

/**
 * Paint every occurrence of `query` inside the transcript container, without
 * touching the DOM React owns. The list is virtualized, so rows mount and
 * unmount as the reader scrolls (and stream in during a turn); a
 * MutationObserver re-paints, at most once a frame. A match split across
 * elements (half of it bold) is not painted — the in-chat result list still
 * finds it, because that matches on the markdown-stripped text.
 *
 * A browser without the Custom Highlight API simply gets no paint.
 */
export function useSearchHighlight(containerRef: RefObject<HTMLElement | null>, query: string | null): void {
  useEffect(() => paintSearchHighlight(containerRef.current, query), [containerRef, query])
}
