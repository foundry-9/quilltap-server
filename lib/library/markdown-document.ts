/**
 * A Markdown file read for display: its frontmatter, its wikilinks turned to
 * links, and the file a link names. One copy for both UIs.
 *
 * @module lib/library/markdown-document
 */

import type { FileInfo } from '@/lib/library/preview-file'

export interface ParsedFrontmatter {
  data: Record<string, unknown>
  content: string
}

/**
 * Parse YAML frontmatter from markdown content
 * Returns the frontmatter data and the content without frontmatter
 */
export function parseFrontmatter(content: string): ParsedFrontmatter {
  // Check if content starts with ---
  if (!content.startsWith('---')) {
    return { data: {}, content }
  }

  // Find the closing ---
  const endIndex = content.indexOf('\n---', 3)
  if (endIndex === -1) {
    return { data: {}, content }
  }

  const yamlContent = content.slice(4, endIndex).trim()
  const markdownContent = content.slice(endIndex + 4).trim()

  // Parse simple YAML (key: value pairs)
  const data: Record<string, unknown> = {}
  const lines = yamlContent.split('\n')

  for (const line of lines) {
    const colonIndex = line.indexOf(':')
    if (colonIndex === -1) continue

    const key = line.slice(0, colonIndex).trim()
    let value: unknown = line.slice(colonIndex + 1).trim()

    // Handle quoted strings
    if ((value as string).startsWith('"') && (value as string).endsWith('"')) {
      value = (value as string).slice(1, -1)
    } else if ((value as string).startsWith("'") && (value as string).endsWith("'")) {
      value = (value as string).slice(1, -1)
    }
    // Handle arrays (simple inline format: [a, b, c])
    else if ((value as string).startsWith('[') && (value as string).endsWith(']')) {
      const arrayContent = (value as string).slice(1, -1)
      value = arrayContent.split(',').map(item => item.trim().replace(/^['"]|['"]$/g, ''))
    }
    // Handle booleans
    else if (value === 'true') {
      value = true
    } else if (value === 'false') {
      value = false
    }
    // Handle numbers
    else if (!isNaN(Number(value)) && value !== '') {
      value = Number(value)
    }

    if (key) {
      data[key] = value
    }
  }

  return { data, content: markdownContent }
}

/**
 * Format a frontmatter value for display
 */
export function formatFrontmatterValue(value: unknown): string {
  if (Array.isArray(value)) {
    return value.join(', ')
  }
  if (typeof value === 'boolean') {
    return value ? 'Yes' : 'No'
  }
  if (value === null || value === undefined) {
    return '—'
  }
  return String(value)
}

/**
 * Process wikilinks in markdown content
 * Converts [[File]], [[File#Header]], [[File|Text]], [[File#Header|Text]]
 * to standard markdown links with special data attributes for navigation
 */
export function processWikilinks(content: string): string {
  // Match wikilinks: [[target]] or [[target|display]] or [[target#header]] or [[target#header|display]]
  const wikilinkRegex = /\[\[([^\]|#]+)(?:#([^\]|]+))?(?:\|([^\]]+))?\]\]/g

  return content.replace(wikilinkRegex, (match, target, header, displayText) => {
    const filename = target.trim()
    const heading = header?.trim()
    const customText = displayText?.trim()

    // Build the display text
    let display: string
    if (customText) {
      display = customText
    } else if (heading) {
      display = `${filename} → ${heading}`
    } else {
      display = filename
    }

    // Build the href - use #wikilink/ prefix which is a valid anchor format
    // URL-encode the parts to handle spaces and special characters
    const encodedFilename = encodeURIComponent(filename)
    const encodedHeading = heading ? encodeURIComponent(heading) : null
    const href = encodedHeading
      ? `#wikilink/${encodedFilename}/${encodedHeading}`
      : `#wikilink/${encodedFilename}`

    return `[${display}](${href})`
  })
}

/**
 * Find a file by name (case-insensitive, with or without extension)
 */
export function findFileByName(files: FileInfo[], targetName: string): FileInfo | null {
  const normalizedTarget = targetName.toLowerCase()

  // Try exact match first (with extension)
  let found = files.find(f =>
    f.originalFilename.toLowerCase() === normalizedTarget ||
    f.originalFilename.toLowerCase() === `${normalizedTarget}.md` ||
    f.originalFilename.toLowerCase() === `${normalizedTarget}.markdown`
  )

  if (found) return found

  // Try matching without extension
  found = files.find(f => {
    const nameWithoutExt = f.originalFilename.replace(/\.(md|markdown)$/i, '').toLowerCase()
    return nameWithoutExt === normalizedTarget
  })

  return found || null
}
