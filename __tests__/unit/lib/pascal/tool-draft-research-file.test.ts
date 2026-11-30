/**
 * Pascal's Workbench — the researched consult and the `file` effect, as the
 * draft model carries them: `llmResearch` round-trips exactly (a definition
 * with no `research` key comes back with none), a filing round-trips, the
 * draft check lands folder / title / content issues on their own controls,
 * and a parameter rename reaches a filing's templates.
 */

import {
  definitionFromDraft,
  draftFromDefinition,
  findParameterReferences,
  newDraftEffect,
  renameParameterEverywhere,
  validateDraft,
  type DraftEffect,
  type DraftIssue,
  type ToolDraft,
} from '@/lib/pascal/tool-draft'
import { MAX_FILE_FOLDER_LENGTH, MAX_MESSAGE_LENGTH, QtapCustomToolSchema } from '@/lib/pascal/custom-tool.types'

const BASE = { name: 'archive_query', description: 'Ask the archive.', outcomes: [{ when: true, message: '-', state: 'info' }] }
const LLM = { prompt: 'Who signed the charter?', errorMessage: 'The archive is shut.' }

function load(document: Record<string, unknown>): ToolDraft {
  const draft = draftFromDefinition(document)
  if (!draft) throw new Error('fixture failed to load')
  return draft
}

function fileEffect(fields: Partial<DraftEffect['file']> = {}): DraftEffect {
  const effect = newDraftEffect('file')
  return { ...effect, file: { ...effect.file, folder: 'Archive Answers', title: 'An answer', content: '{{llm}}', ...fields } }
}

function issuesOn(draft: ToolDraft, field: 'folder' | 'title' | 'content'): DraftIssue[] {
  return validateDraft(draft).filter((issue) => issue.where.section === 'effect' && issue.where.field === field)
}

describe('llmResearch round-trip', () => {
  it.each(['chat', 'instance'] as const)('carries research "%s" both ways', (reach) => {
    const document = { ...BASE, llm: { ...LLM, research: reach } }
    const draft = load(document)
    expect(draft.llmResearch).toBe(reach)
    const emitted = definitionFromDraft(draft)
    expect(emitted.llm).toEqual({ ...LLM, research: reach })
    expect(QtapCustomToolSchema.safeParse(emitted).success).toBe(true)
  })

  it('reads an absent research key as none and emits no key back', () => {
    const draft = load({ ...BASE, llm: LLM })
    expect(draft.llmResearch).toBe('none')
    const llm = definitionFromDraft(draft).llm as Record<string, unknown>
    expect(llm).toEqual(LLM)
    expect('research' in llm).toBe(false)
  })

  it('emits no research while the consult is off', () => {
    const draft = load({ ...BASE, llm: { ...LLM, research: 'instance' } })
    draft.llmEnabled = false
    expect(definitionFromDraft(draft).llm).toBeUndefined()
  })
})

describe('file effects', () => {
  it('round-trips a filing with and without a when', () => {
    const effects = [
      { file: { store: 'project', folder: 'Archive Answers', title: '{{params.question}}', content: '{{llm}}' } },
      {
        when: { outcome: { eq: 'success' } },
        file: { store: 'character', folder: 'Records/Archive', title: 'Found', content: 'It was {{llm}}.' },
        intervene: false,
      },
    ]
    const document = {
      ...BASE,
      parameters: { question: { type: 'string', default: 'who?' } },
      llm: LLM,
      effects,
    }
    const draft = load(document)
    expect(draft.effects.map((e) => e.kind)).toEqual(['file', 'file'])
    expect(draft.effects[1].file).toEqual({ store: 'character', folder: 'Records/Archive', title: 'Found', content: 'It was {{llm}}.' })
    const emitted = definitionFromDraft(draft)
    expect(emitted.effects).toEqual(effects)
    expect(QtapCustomToolSchema.safeParse(emitted).success).toBe(true)
  })

  it('gives a new filing the project store and blanks', () => {
    expect(newDraftEffect('file').file).toEqual({ store: 'project', folder: '', title: '', content: '' })
  })

  it('trims the folder and title on save, and leaves content as written', () => {
    const draft = load({ ...BASE, llm: LLM })
    draft.effects = [fileEffect({ folder: ' Archive ', title: ' A title ', content: '  {{llm}}\n' })]
    expect(definitionFromDraft(draft).effects).toEqual([
      { file: { store: 'project', folder: 'Archive', title: 'A title', content: '  {{llm}}\n' } },
    ])
  })

  it('flags blank folder, title and content on their own fields', () => {
    const draft = load({ ...BASE, llm: LLM })
    draft.effects = [newDraftEffect('file')]
    for (const field of ['folder', 'title', 'content'] as const) {
      expect(issuesOn(draft, field).map((i) => i.severity)).toEqual(['error'])
    }
  })

  it('reports every folder rule fileFolderProblems states, on the folder', () => {
    const draft = load({ ...BASE, llm: LLM })
    draft.effects = [fileEffect({ folder: 'Archive/../{{params.x}}' })]
    const messages = issuesOn(draft, 'folder').map((i) => i.message)
    expect(messages).toEqual(
      expect.arrayContaining([
        'the folder is written literally and takes no placeholders',
        'the folder may not contain a "." or ".." segment',
      ])
    )
    expect(issuesOn(draft, 'folder').every((i) => i.severity === 'error')).toBe(true)
  })

  it('flags a leading slash and an over-long folder', () => {
    const draft = load({ ...BASE, llm: LLM })
    draft.effects = [fileEffect({ folder: '/Archive' })]
    expect(issuesOn(draft, 'folder').map((i) => i.message)).toContain(
      'the folder is a relative path with no leading or trailing slash'
    )
    draft.effects = [fileEffect({ folder: 'a'.repeat(MAX_FILE_FOLDER_LENGTH + 1) })]
    expect(issuesOn(draft, 'folder').some((i) => i.message.includes(String(MAX_FILE_FOLDER_LENGTH)))).toBe(true)
  })

  it('flags title and content over the message cap', () => {
    const draft = load({ ...BASE, llm: LLM })
    const long = 'x'.repeat(MAX_MESSAGE_LENGTH + 1)
    draft.effects = [fileEffect({ title: long, content: long })]
    expect(issuesOn(draft, 'title').some((i) => i.severity === 'error')).toBe(true)
    expect(issuesOn(draft, 'content').some((i) => i.severity === 'error')).toBe(true)
  })

  it('audits placeholders as a log line does — {{llm}} warns while the consult is off', () => {
    const draft = load(BASE)
    draft.effects = [fileEffect({ title: 'About {{params.ghost}}', content: '{{llm}}' })]
    const title = issuesOn(draft, 'title')
    const content = issuesOn(draft, 'content')
    expect(title).toEqual([expect.objectContaining({ severity: 'warning', message: expect.stringContaining('params.ghost') })])
    expect(content).toEqual([expect.objectContaining({ severity: 'warning', message: expect.stringContaining('{{llm}}') })])

    draft.llmEnabled = true
    draft.llmPrompt = LLM.prompt
    draft.llmErrorMessage = LLM.errorMessage
    expect(issuesOn(draft, 'content')).toEqual([])
  })

  it('a valid filing raises no issues at all', () => {
    const draft = load({ ...BASE, llm: LLM })
    draft.effects = [fileEffect()]
    expect(validateDraft(draft).filter((i) => i.where.section === 'effect')).toEqual([])
  })
})

describe('a parameter rename through a filing', () => {
  it('rewrites the title and content, and the usage list names both', () => {
    const draft = load({
      ...BASE,
      parameters: { question: { type: 'string', default: 'who?' } },
      llm: LLM,
      effects: [
        {
          file: {
            store: 'general',
            folder: 'Answers',
            title: 'On {{params.question}}',
            content: 'Asked {{ params.question }}: {{llm}}',
          },
        },
      ],
    })

    expect(findParameterReferences(draft, 'question')).toEqual(
      expect.arrayContaining(["effect 1: the filing's title renders it", "effect 1: the filing's content renders it"])
    )

    const renamed = renameParameterEverywhere(draft, 'question', 'query')
    expect(renamed.effects[0].file).toEqual({
      store: 'general',
      folder: 'Answers',
      title: 'On {{params.query}}',
      content: 'Asked {{params.query}}: {{llm}}',
    })
    expect(findParameterReferences(renamed, 'question')).toEqual([])
  })
})
