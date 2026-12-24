/**
 * What the Workbench's JSON editor says of its text: not JSON, not a tool
 * (with each fault named), or valid, with the keys it does not know.
 */

import { assessJsonText } from '@/lib/ui/custom-tools/definition-text'
import { newDraft, serializeDraft } from '@/lib/pascal/tool-draft'

function valid(): Record<string, unknown> {
  const draft = newDraft()
  draft.name = 'lucky'
  draft.description = 'Tries one’s luck.'
  draft.outcomes = [draft.outcomes[1]]
  return JSON.parse(serializeDraft(draft))
}

describe('assessJsonText', () => {
  it('names broken JSON', () => {
    const result = assessJsonText('{ "name": ')
    expect(result.valid).toBe(false)
    expect(result.issues).toHaveLength(1)
    expect(result.issues[0]).toMatch(/^Not valid JSON: \S/)
    expect(result.unknownKeys).toEqual([])
  })

  it('accepts a sound definition and lists the keys it does not know', () => {
    expect(assessJsonText(JSON.stringify(valid()))).toEqual({ valid: true, issues: [], unknownKeys: [] })
    expect(assessJsonText(JSON.stringify({ ...valid(), flourish: 1 }))).toEqual({
      valid: true,
      issues: [],
      unknownKeys: ['flourish'],
    })
  })

  it('names each fault of a definition that is not a tool, by its path', () => {
    const result = assessJsonText(JSON.stringify({ ...valid(), outcomes: [{ state: 'nonsense' }], flourish: 1 }))
    expect(result.valid).toBe(false)
    expect(result.issues.some((issue) => issue.startsWith('outcomes.0.state: '))).toBe(true)
    expect(result.unknownKeys).toEqual(['flourish'])
    expect('summary' in result && result.summary).toBeTruthy()
  })

  it('names a fault of the whole document with no path before it', () => {
    const result = assessJsonText('[]')
    expect(result.valid).toBe(false)
    expect(result.issues[0]).not.toMatch(/^:/)
    expect(result.issues[0]).toMatch(/^Invalid input/)
  })
})
