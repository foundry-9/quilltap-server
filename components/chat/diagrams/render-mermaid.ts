/**
 * Mermaid renderer. Loaded only when a ```mermaid fence is first drawn — the
 * library is large and most chats never need it.
 */

import type { InitializeConfig, Mermaid } from 'mermaid'
import type { DiagramStyle } from '@/lib/markdown/diagrams'
import { lazyAsync } from '@/lib/utils/lazy-async'
import { enqueueRender, nextRenderId, seedFromSource } from './render-queue'
import { readDiagramPalette, type DiagramPalette } from './diagram-theme'
import { confineMermaidSvg } from './sanitize-svg'
import type { RenderedDiagram } from './types'

/**
 * Loaded once per page; a failed load is retried by the next diagram.
 *
 * Mermaid 13 draws the hand-drawn look only when its plugin is registered
 * (without it `handDrawn` is an unknown key and the diagram is drawn plain), so
 * the two load and register together. Registering changes no default: a
 * diagram is sketched only when the config below asks for it.
 */
const loadMermaid: () => Promise<Mermaid> = lazyAsync(async () => {
  const [{ default: mermaid }, { handDrawn }] = await Promise.all([
    import('mermaid'),
    import('@mermaid-js/plugin-hand-drawn'),
  ])
  await mermaid.registerPlugins([handDrawn])
  return mermaid
})

/**
 * `initialize`'s config plus the hand-drawn plugin's two keys, which the
 * plugin adds to Mermaid's schema at run time but not to its types.
 */
type MermaidInit = InitializeConfig & { handDrawn?: boolean; handDrawnSeed?: number }

function configFor(palette: DiagramPalette, style: DiagramStyle, seed: number): MermaidInit {
  const handDrawn = style === 'handDrawn'
  const fontFamily = handDrawn ? palette.handFontFamily : palette.fontFamily
  return {
    startOnLoad: false,
    // No click handlers; diagram-side `%%{init}%%` directives cannot loosen it
    // (securityLevel is a secure key). Labels are always SVG text in Mermaid
    // 13 — HTML labels need a plugin this never registers — so there is no
    // `<foreignObject>` and no `<style>` in what it draws.
    securityLevel: 'strict',
    // Literal colours rather than `var(--mermaid-*)` with relative-colour
    // fallbacks: the palette below is already the theme's, and the copied /
    // downloaded SVG then reads correctly outside a browser.
    output: { cssVariables: false },
    theme: 'base',
    // The plugin's own keys. `handDrawn: false` is the only value that draws
    // plain; the v12 `look` key is ignored with a warning.
    handDrawn,
    // Stable wobble: the same source always sketches the same way.
    handDrawnSeed: seed,
    fontFamily,
    themeVariables: {
      darkMode: palette.darkMode,
      background: palette.card,
      fontFamily,
      primaryColor: palette.secondary,
      primaryTextColor: palette.secondaryForeground,
      primaryBorderColor: palette.primary,
      secondaryColor: palette.accent,
      secondaryTextColor: palette.accentForeground,
      secondaryBorderColor: palette.border,
      tertiaryColor: palette.muted,
      tertiaryTextColor: palette.foreground,
      tertiaryBorderColor: palette.border,
      mainBkg: palette.secondary,
      nodeBorder: palette.primary,
      clusterBkg: palette.muted,
      clusterBorder: palette.border,
      lineColor: palette.mutedForeground,
      textColor: palette.foreground,
      titleColor: palette.foreground,
      edgeLabelBackground: palette.card,
      noteBkgColor: palette.accent,
      noteTextColor: palette.accentForeground,
      noteBorderColor: palette.border,
      actorBkg: palette.secondary,
      actorBorder: palette.primary,
      actorTextColor: palette.secondaryForeground,
      signalColor: palette.foreground,
      signalTextColor: palette.foreground,
      labelBoxBkgColor: palette.secondary,
      labelTextColor: palette.foreground,
    },
  }
}

/**
 * Parse, then render, one Mermaid diagram. A syntax error rejects with
 * Mermaid's own message (from `parse`, before any render is attempted).
 */
export function renderMermaid(
  source: string,
  options: { style: DiagramStyle; host: Element },
): Promise<RenderedDiagram> {
  return enqueueRender(async () => {
    const mermaid = await loadMermaid()
    const palette = readDiagramPalette(options.host)
    // Re-initialize inside the queue before every render: the look and the
    // theme are initialize-time options, and nothing else can interleave here.
    mermaid.initialize(configFor(palette, options.style, seedFromSource(source)))

    await mermaid.parse(source)

    // Mermaid 13 renders without touching the page, so there is no scratch
    // element to clean up; the id only prefixes the ids inside the drawing.
    const { svg } = await mermaid.render(nextRenderId('qt-mermaid'), source)
    // Links open in a new tab; images load only from inline data.
    return { svg: confineMermaidSvg(svg) }
  })
}
