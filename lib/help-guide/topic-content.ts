/**
 * A help page's Markdown as a person reads it: without its frontmatter and
 * without the sections written for the help characters. Shared by the React
 * and Angular help readers.
 *
 * @module lib/help-guide/topic-content
 */

/**
 * Strip YAML frontmatter from markdown content
 */
function stripFrontmatter(content: string): string {
  const match = content.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/)
  return match ? content.slice(match[0].length) : content
}

/**
 * Remove LLM-only sections that should not be shown to human readers:
 * - "## In-Chat Navigation"
 * - "## In-Chat Settings Access"
 */
function removeLlmSections(content: string): string {
  const sectionsToRemove = ['## In-Chat Navigation', '## In-Chat Settings Access']
  let result = content
  for (const header of sectionsToRemove) {
    const headerIndex = result.indexOf(header)
    if (headerIndex === -1) continue
    // Find the next H2 after this section, or end of content
    const afterHeader = result.indexOf('\n## ', headerIndex + header.length)
    if (afterHeader === -1) {
      // Remove from header to end
      result = result.slice(0, headerIndex).trimEnd()
    } else {
      // Remove from header to next H2
      result = result.slice(0, headerIndex) + result.slice(afterHeader)
    }
  }
  return result
}

/**
 * Process "Related Pages" section links to use document IDs instead of filenames.
 * Transforms [Title](filename.md) links within the Related Pages section.
 */
export function processContent(content: string): string {
  let result = stripFrontmatter(content)
  result = removeLlmSections(result)
  return result.trim()
}
