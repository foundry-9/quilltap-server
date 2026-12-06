/**
 * A prompt's name and a scenario's description are written into YAML
 * frontmatter by `buildSystemPromptFile` / `buildScenarioFile` and read back
 * by `parsePromptFile` / `parseScenarioFile`. Every value must come back as
 * the string that was written: a name like `[NSFW] Romance` or `1984` used to
 * be written plain, then vanish or change type on read, and a description
 * like `[OOC] a quiet scene` broke the whole frontmatter block (the id fell
 * back to the path hash, and `archived` and the description were lost).
 */

import { buildScenarioFile, buildSystemPromptFile } from '@/lib/characters/vault/layout'
import { parsePromptFile, parseScenarioFile } from '@/lib/characters/vault/parsers'
import type { CharacterScenario, CharacterSystemPrompt } from '@/lib/schemas/character.types'

const ID = '11111111-1111-4111-8111-111111111111'

function doc(content: string, relativePath: string) {
  return {
    content,
    mountPointId: '00000000-0000-4000-8000-000000000001',
    relativePath,
    fileName: relativePath.split('/').pop()!,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  } as unknown as Parameters<typeof parsePromptFile>[0]
}

const AWKWARD_VALUES = [
  '[NSFW] Romance',
  '*Default*',
  '1984',
  '3.14',
  'true',
  'no',
  'null',
  '~',
  '&x Bob',
  '{braces}',
  '- dash',
  '? query',
  '@handle',
  '`tick`',
  '| pipe',
  '> fold',
  '%percent',
  '!tag',
  'Bob #1',
  'Ratio: 2',
  'It\'s "quoted"',
  'Plain Name',
]

describe('vault frontmatter round-trip', () => {
  it.each(AWKWARD_VALUES)('keeps the prompt name %j', (name) => {
    const prompt = { id: ID, name, content: 'body', isDefault: false } as CharacterSystemPrompt
    const parsed = parsePromptFile(doc(buildSystemPromptFile(prompt), 'Prompts/x.md'), 'char-1')
    expect(parsed).not.toBeNull()
    expect(parsed!.name).toBe(name)
    expect(parsed!.id).toBe(ID)
  })

  it.each(AWKWARD_VALUES)('keeps the scenario description %j with its id and archived flag', (description) => {
    const scenario = { id: ID, title: 'T', content: 'body', description, archived: true } as CharacterScenario
    const parsed = parseScenarioFile(doc(buildScenarioFile(scenario), 'Scenarios/t.md'), 'char-1')
    expect(parsed).not.toBeNull()
    expect(parsed!.id).toBe(ID)
    expect(parsed!.archived).toBe(true)
    expect(parsed!.description).toBe(description)
  })

  it('leaves an ordinary name unquoted', () => {
    const file = buildSystemPromptFile({ id: ID, name: 'Plain Name', content: 'body', isDefault: false } as CharacterSystemPrompt)
    expect(file).toContain('\nname: Plain Name\n')
  })
})
