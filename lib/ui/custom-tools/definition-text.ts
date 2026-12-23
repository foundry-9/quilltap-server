/**
 * A tool definition as the Workbench's JSON editor holds it. Shared by both
 * UIs (5.0 port).
 *
 * @module lib/ui/custom-tools/definition-text
 */

import { collectUnknownKeys, formatDefinitionIssues } from '@/lib/pascal/custom-tool.types'
import { parseDefinitionText } from '@/lib/pascal/tool-draft'

/** What the JSON editor's text amounts to: valid, or the issues against it. */
export function assessJsonText(text: string) {
  const parsed = parseDefinitionText(text)
  if (!parsed.ok && parsed.stage === 'json') {
    return { valid: false as const, issues: [`Not valid JSON: ${parsed.reason}`], unknownKeys: [] as string[] }
  }
  if (!parsed.ok) {
    return {
      valid: false as const,
      issues: parsed.error.issues.map(
        (issue) => `${issue.path.length ? `${issue.path.join('.')}: ` : ''}${issue.message}`
      ),
      summary: formatDefinitionIssues(parsed.error),
      unknownKeys: collectUnknownKeys(parsed.raw),
    }
  }
  return { valid: true as const, issues: [] as string[], unknownKeys: collectUnknownKeys(parsed.raw) }
}
