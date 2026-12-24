/**
 * Tinting `{{char}}` / `{{user}}` template tokens with the CSS Custom
 * Highlight API.
 *
 * The half of template-token highlighting that knows the DOM but no editor:
 * the matcher for the tokens (and the names that could become them), the scan
 * of an editable root's text nodes into DOM `Range`s, and the document-wide
 * pool every mounted editor contributes its ranges to. One copy for the
 * Lexical plugin (`components/markdown-editor/TemplateTokenHighlightPlugin.tsx`)
 * and the Angular editor's (`web/src/app/editor/template-token-plugin.ts`).
 * The two highlights (`qt-template-char`, `qt-template-user`) are styled in
 * `web/src/styles/_app-rules.css`.
 *
 * @module lib/editor/template-token-highlight
 */

export type Kind = 'char' | 'user'

const HIGHLIGHT_NAMES: Record<Kind, string> = {
  char: 'qt-template-char',
  user: 'qt-template-user',
}

/** Ranges contributed by each mounted editor, keyed by its instance id. */
export const pool = new Map<string, Record<Kind, Range[]>>()

interface HighlightRegistry {
  set(name: string, highlight: unknown): void
  delete(name: string): void
}

export function registry(): { highlights: HighlightRegistry; Highlight: new (...ranges: Range[]) => unknown } | null {
  if (typeof window === 'undefined') return null
  const css = (window as unknown as { CSS?: { highlights?: HighlightRegistry } }).CSS
  const Highlight = (window as unknown as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight
  if (!css?.highlights || !Highlight) return null
  return { highlights: css.highlights, Highlight }
}

export function repaint(): void {
  const reg = registry()
  if (!reg) return
  for (const kind of ['char', 'user'] as const) {
    const ranges = [...pool.values()].flatMap((entry) => entry[kind])
    if (ranges.length === 0) reg.highlights.delete(HIGHLIGHT_NAMES[kind])
    else reg.highlights.set(HIGHLIGHT_NAMES[kind], new reg.Highlight(...ranges))
  }
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export interface TemplateTokenMatcher {
  regex: RegExp
  kindOf: (match: string) => Kind
}

/** Build the matcher once per name pair: tokens always, names when given. */
export function buildMatcher(characterName?: string | null, userName?: string | null): TemplateTokenMatcher {
  const parts = ['\\{\\{char\\}\\}', '\\{\\{user\\}\\}']
  const charName = characterName?.trim()
  const partnerName = userName?.trim()
  if (charName) parts.push(escapeRegex(charName))
  if (partnerName && partnerName.toLowerCase() !== charName?.toLowerCase()) parts.push(escapeRegex(partnerName))
  const regex = new RegExp(parts.join('|'), 'gi')
  return {
    regex,
    kindOf: (match) => {
      const lower = match.toLowerCase()
      if (lower === '{{char}}') return 'char'
      if (lower === '{{user}}') return 'user'
      return charName && lower === charName.toLowerCase() ? 'char' : 'user'
    },
  }
}

/** The ranges of every match in the text nodes under `root`, by kind. */
export function findTemplateTokenRanges(
  root: HTMLElement | null,
  { regex, kindOf }: TemplateTokenMatcher,
): Record<Kind, Range[]> {
  const found: Record<Kind, Range[]> = { char: [], user: [] }
  if (root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent ?? ''
      regex.lastIndex = 0
      for (let m = regex.exec(text); m; m = regex.exec(text)) {
        const range = document.createRange()
        range.setStart(node, m.index)
        range.setEnd(node, m.index + m[0].length)
        found[kindOf(m[0])].push(range)
      }
    }
  }
  return found
}
