/**
 * What a drawn diagram's two front ends share beside the engines: the cache of
 * drawings, the words round a drawing, and what the lightbox says and names.
 * No framework.
 *
 * @module lib/ui/diagrams/drawing
 */

import type { DiagramEngine, DiagramStyle } from '@/lib/markdown/diagrams'
import { createCache } from '@/lib/utils/cache'

import { DiagramExportError } from './export-png'

/** Each engine by its own name. */
export const DIAGRAM_ENGINE_NAMES: Record<DiagramEngine, string> = {
  graphviz: 'Graphviz',
  mermaid: 'Mermaid',
  svg: 'SVG',
}

/** What an engine's picture is called: raw SVG is a drawing, the rest are diagrams. */
export function diagramKind(engine: DiagramEngine): 'Drawing' | 'Diagram' {
  return engine === 'svg' ? 'Drawing' : 'Diagram'
}

/**
 * Rendered SVG by (engine, style, theme, source). The Salon transcript is
 * virtualized, so rows unmount and remount as they scroll: a remount that
 * finds its drawing here shows it at once, with no placeholder and no change
 * of height under the virtualizer. Bounded, least recently used first out.
 */
const RENDER_CACHE_LIMIT = 64
export const diagramRenderCache = createCache<string>('diagrams.renders', { maxEntries: RENDER_CACHE_LIMIT })

/** Test seam: forget every cached drawing. */
export function clearDiagramRenderCache(): void {
  diagramRenderCache.clear()
}

/** A drawing's place in the cache. `themeKey` names the theme as it stands. */
export function diagramCacheKey(engine: DiagramEngine, style: DiagramStyle, themeKey: string, source: string): string {
  // Raw SVG ignores both the style and the theme.
  return engine === 'svg' ? `svg|${source}` : `${engine}|${style}|${themeKey}|${source}`
}

/** Shown over a diagram that could not be drawn. */
export const DIAGRAM_BLOT_NOTE = 'The draughtsman’s pen has blotted — the diagram below could not be drawn.'

/** Pixels a press may wander and still count as a click on the backdrop. */
export const CLICK_SLOP = 4

/** Why a drawing did not reach the clipboard as a PNG. */
export function pngFailureMessage(err: unknown): string {
  if (err instanceof DiagramExportError) {
    if (err.reason === 'tainted') return 'The browser would not let this drawing be copied as a picture.'
    if (err.reason === 'too-large') return 'This drawing is too large to copy as a picture.'
    return 'The drawing could not be turned into a picture.'
  }
  return 'The picture could not be put on the clipboard.'
}

/** A file name for the shared PNG, from the dialog's label. */
export function diagramFilename(label: string): string {
  const stem = label.replace(/[^\p{L}\p{N} _-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80)
  return `${stem || 'diagram'}.png`
}
