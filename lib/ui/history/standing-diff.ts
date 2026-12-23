/**
 * A proposed change to a history's standing facts, line by line against the
 * file as it stands, frontmatter aside. Shared by React's `StandingFactsDiff`
 * and the Angular app's.
 *
 * Client-safe.
 *
 * @module lib/ui/history/standing-diff
 */

import { diffLines } from '@/lib/doc-edit/line-diff'

function bodyOf(text: string): string {
  if (!text.startsWith('---\n')) return text
  const end = text.indexOf('\n---', 4)
  return end === -1 ? text : text.slice(end + 4).replace(/^\n/, '')
}

export function standingFactsDiff(current: string, proposed: string) {
  return diffLines(bodyOf(current).trimEnd().split('\n'), bodyOf(proposed).trimEnd().split('\n'))
}

export function standingFactsWords(text: string): number {
  return bodyOf(text).split(/\s+/).filter(Boolean).length
}
