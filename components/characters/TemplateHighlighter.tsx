'use client'

import { useMemo } from 'react'
import { escapeRegex } from '@/lib/utils/regex'

export {
  applyTemplateTransform,
  collectTemplateFields,
  countTemplateLiterals,
  countTemplateReplacements,
  replaceTemplateWithName,
  replaceWithTemplate,
  type TemplatableCharacter,
  type TemplateFieldDescriptor,
} from '@/lib/ui/character/template-fields'

interface HighlightMatch {
  type: 'char' | 'user'
  start: number
  end: number
}

interface TemplateHighlighterProps {
  content: string
  characterName: string
  userCharacterName?: string | null
  showHighlights?: boolean
}

/**
 * Highlights occurrences of character and user character names in text
 * that could be replaced with {{char}} and {{user}} templates.
 * Uses case-insensitive matching.
 */
export function TemplateHighlighter({
  content,
  characterName,
  userCharacterName,
  showHighlights = true,
}: TemplateHighlighterProps) {
  const { highlightedContent, charCount, userCount } = useMemo(() => {
    if (!content || !showHighlights) {
      return { highlightedContent: content, charCount: 0, userCount: 0 }
    }

    const matches: HighlightMatch[] = []

    // Find all character name matches (case-insensitive)
    if (characterName && characterName.length > 0) {
      const charRegex = new RegExp(escapeRegex(characterName), 'gi')
      let match
      while ((match = charRegex.exec(content)) !== null) {
        matches.push({
          type: 'char',
          start: match.index,
          end: match.index + match[0].length,
        })
      }
    }

    // Find all user character name matches (case-insensitive)
    if (userCharacterName && userCharacterName.length > 0) {
      const userRegex = new RegExp(escapeRegex(userCharacterName), 'gi')
      let match
      while ((match = userRegex.exec(content)) !== null) {
        // Check for overlap with existing matches
        const overlaps = matches.some(
          m => (match!.index >= m.start && match!.index < m.end) ||
               (match!.index + match![0].length > m.start && match!.index + match![0].length <= m.end)
        )
        if (!overlaps) {
          matches.push({
            type: 'user',
            start: match.index,
            end: match.index + match[0].length,
          })
        }
      }
    }

    // Sort matches by start position
    matches.sort((a, b) => a.start - b.start)

    // Count matches
    const charCount = matches.filter(m => m.type === 'char').length
    const userCount = matches.filter(m => m.type === 'user').length

    if (matches.length === 0) {
      return { highlightedContent: content, charCount: 0, userCount: 0 }
    }

    // Build highlighted content
    const parts: React.ReactNode[] = []
    let lastEnd = 0

    matches.forEach((match, index) => {
      // Add text before this match
      if (match.start > lastEnd) {
        parts.push(content.slice(lastEnd, match.start))
      }

      // Add highlighted text
      const matchedText = content.slice(match.start, match.end)
      if (match.type === 'char') {
        parts.push(
          <span
            key={`char-${index}`}
            className="px-0.5 rounded border-b-2 qt-badge-chat qt-border-info"
            title={`Could be replaced with {{char}}`}
          >
            {matchedText}
          </span>
        )
      } else {
        parts.push(
          <span
            key={`user-${index}`}
            className="px-0.5 rounded border-b-2 qt-badge-user-character qt-border-success"
            title={`Could be replaced with {{user}}`}
          >
            {matchedText}
          </span>
        )
      }

      lastEnd = match.end
    })

    // Add remaining text
    if (lastEnd < content.length) {
      parts.push(content.slice(lastEnd))
    }

    return {
      highlightedContent: <>{parts}</>,
      charCount,
      userCount,
    }
  }, [content, characterName, userCharacterName, showHighlights])

  return (
    <span className="whitespace-pre-wrap">
      {highlightedContent}
    </span>
  )
}
