/**
 * What Document Mode's pane works out about the document it shows: its word
 * count, its frontmatter as a table, its `qtap://` address and the name it is
 * shared under. Shared by the React and the Angular pane; no framework.
 *
 * @module lib/ui/document-mode/pane
 */

import YAML from 'yaml'

import { formatQtapUri } from '@/lib/doc-edit/qtap-uri'
import { mimeTypeForName } from '@/lib/folder-browser/preview-kind'

import type { ActiveDocument } from './document-mode'

/**
 * Word count utility
 */
export function countWords(text: string): number {
  const trimmed = text.trim()
  if (!trimmed) return 0
  return trimmed.split(/\s+/).length
}

/** How long the code editor waits after typing before handing the text up; the document's own autosave waits after that. */
export const CODE_EDITOR_EMIT_MS = 150

export interface ExtractedFrontmatter {
  rawBlock: string | null
  body: string
  data: Record<string, unknown>
}

function parseLooseFrontmatterData(yamlContent: string): Record<string, unknown> {
  const data: Record<string, unknown> = {}
  for (const line of yamlContent.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const colonIndex = trimmed.indexOf(':')
    if (colonIndex === -1) continue

    const key = trimmed.slice(0, colonIndex).trim()
    const value = trimmed.slice(colonIndex + 1).trim()
    if (!key) continue
    data[key] = value || '\u2014'
  }
  return data
}

/**
 * A Markdown file cut at its frontmatter: the block exactly as written (it is
 * put back in front of the body on every edit), the body, and what the block
 * says. A block YAML cannot read is shown line by line.
 */
export function extractFrontmatter(content: string): ExtractedFrontmatter {
  const match = content.match(/^---\n([\s\S]*?)\n---(?:\n|$)/)
  if (!match) {
    return {
      rawBlock: null,
      body: content,
      data: {},
    }
  }

  const rawBlock = match[0]
  const yamlContent = match[1]
  const body = content.slice(rawBlock.length)

  try {
    const parsed = YAML.parse(yamlContent)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return {
        rawBlock,
        body,
        data: parsed as Record<string, unknown>,
      }
    }
  } catch {
    // If YAML parsing fails, fall back to a line-based view so metadata still appears.
  }

  return {
    rawBlock,
    body,
    data: parseLooseFrontmatterData(yamlContent),
  }
}

export function frontmatterValueToText(value: unknown): string {
  if (value === null || value === undefined) return '\u2014'
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

/** The items of a list value, written as YAML or inline (`[a, b]`); null when it is not a list. */
export function toChipValues(value: unknown): string[] | null {
  if (Array.isArray(value)) {
    return value
      .map((item) => frontmatterValueToText(item).trim())
      .filter(Boolean)
  }

  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) return null

  const inlineItems = trimmed.slice(1, -1)
    .split(',')
    .map((item) => item.trim().replace(/^['"]|['"]$/g, ''))
    .filter(Boolean)

  return inlineItems.length > 0 ? inlineItems : null
}

/** The document's address, as the pane shows and copies it. */
export function documentPaneUri(document: Pick<ActiveDocument, 'scope' | 'mountPoint' | 'mountPointName' | 'filePath'>): string {
  if (document.scope === 'project' || document.scope === 'general') {
    return formatQtapUri({
      scope: document.scope,
      path: document.filePath,
    })
  }

  // The address a person reads names the store; the id the row records is
  // the fallback when the name is not known.
  return formatQtapUri({
    scope: 'document_store',
    mountPoint: (document.mountPointName ?? document.mountPoint)?.trim() || 'self',
    path: document.filePath,
  })
}

/**
 * The name and type the text on screen is shared under: the file's own name.
 * Everything the pane edits is text, whatever its extension says.
 */
export function documentShareName(document: Pick<ActiveDocument, 'filePath' | 'displayTitle'>): { filename: string; mimeType: string } {
  const filename = document.filePath.split('/').pop() || document.displayTitle
  const mimeType = mimeTypeForName(filename) === 'application/octet-stream'
    ? 'text/plain'
    : mimeTypeForName(filename)
  return { filename, mimeType }
}
