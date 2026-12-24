/**
 * The roleplay-template editor's form: from a stored template and back to what
 * a save sends, how a delimiter row follows what is typed, and the drafted
 * formatting paragraph.
 */

import {
  EMPTY_ADD_ONS,
  EMPTY_DELIMITER,
  INITIAL_FORM_DATA,
  templatePayload,
  templateToFormData,
  withDelimiterField,
  withFormattingHint,
  type DelimiterFormEntry,
  type RoleplayTemplate,
  type TemplateFormData,
} from '@/lib/ui/roleplay-templates/template-form'
import { DEFAULT_TAG_TOKEN_PATTERN, type TemplateDelimiter } from '@/lib/schemas/template.types'

const stored = (over: Partial<RoleplayTemplate> = {}): RoleplayTemplate => ({
  id: 't1',
  name: 'Stored',
  description: null,
  systemPrompt: 'Write well.',
  isBuiltIn: false,
  tags: [],
  delimiters: [],
  narrationDelimiters: '*',
  createdAt: '',
  updatedAt: '',
  ...over,
})

const form = (over: Partial<TemplateFormData> = {}): TemplateFormData => ({ ...INITIAL_FORM_DATA, ...over })
const row = (over: Partial<DelimiterFormEntry> = {}): DelimiterFormEntry => ({
  ...EMPTY_DELIMITER,
  name: 'Aside',
  buttonName: 'As',
  style: 'qt-chat-ooc',
  ...over,
})

const WRAP: TemplateDelimiter = { kind: 'wrap', name: 'Speech', buttonName: 'Sp', delimiters: '"', style: 'qt-chat-dialogue' }
const PAIR: TemplateDelimiter = {
  kind: 'wrap',
  name: 'Aside',
  buttonName: 'As',
  delimiters: ['((', '))'],
  style: 'qt-chat-ooc',
  matchCurlyQuotes: true,
  closeOptional: true,
  hideDelimiter: true,
  addOns: { ...EMPTY_ADD_ONS, italic: true },
}
const LINE: TemplateDelimiter = { kind: 'linePrefix', name: 'Note', buttonName: 'N', marker: '// ', style: 'qt-chat-ooc' }
const TAG: TemplateDelimiter = {
  kind: 'tagPrefix',
  name: 'Radio',
  buttonName: 'R',
  open: '<',
  close: '>',
  tokenPattern: '[A-Z]+',
  style: 'qt-roleplay-1',
}

describe('templateToFormData', () => {
  it('fills the form under the name given', () => {
    const data = templateToFormData(stored({ description: 'Mine' }), 'Copy of Stored')
    expect(data).toMatchObject({
      name: 'Copy of Stored',
      description: 'Mine',
      systemPrompt: 'Write well.',
      narrationDelimiterMode: 'single',
      narrationOpen: '*',
      narrationClose: '*',
      delimiters: [],
      unmarkedEnabled: false,
      unmarkedStyle: 'qt-roleplay-plain',
      unmarkedAddOns: EMPTY_ADD_ONS,
      markdownAsterisks: true,
    })
    expect(templateToFormData(stored(), 'x').description).toBe('')
  })

  it('reads a narration pair, and unmarked narration', () => {
    expect(templateToFormData(stored({ narrationDelimiters: ['[', ']'] }), 'x')).toMatchObject({
      narrationDelimiterMode: 'pair',
      narrationOpen: '[',
      narrationClose: ']',
    })
    expect(templateToFormData(stored({ narrationDelimiters: null }), 'x')).toMatchObject({
      narrationDelimiterMode: 'none',
      narrationOpen: '*',
      narrationClose: '*',
    })
  })

  it('reads the unmarked style and the asterisk choice', () => {
    const data = templateToFormData(
      stored({ unmarkedStyle: { style: 'qt-roleplay-quiet', addOns: { bold: true } as never }, markdownAsterisks: false }),
      'x',
    )
    expect(data).toMatchObject({
      unmarkedEnabled: true,
      unmarkedStyle: 'qt-roleplay-quiet',
      unmarkedAddOns: { ...EMPTY_ADD_ONS, bold: true },
      markdownAsterisks: false,
    })
  })

  it('reads each kind of delimiter into its row', () => {
    const [wrap, pair, line, tag, bare] = templateToFormData(
      stored({ delimiters: [WRAP, PAIR, LINE, TAG, { ...TAG, tokenPattern: undefined }] }),
      'x',
    ).delimiters
    expect(wrap).toMatchObject({ kind: 'wrap', delimiterMode: 'single', delimiterOpen: '"', delimiterClose: '"' })
    expect(wrap).toMatchObject({ hideDelimiter: false, matchCurlyQuotes: false, closeOptional: false, addOns: EMPTY_ADD_ONS })
    expect(pair).toMatchObject({
      kind: 'wrap',
      delimiterMode: 'pair',
      delimiterOpen: '((',
      delimiterClose: '))',
      hideDelimiter: true,
      matchCurlyQuotes: true,
      closeOptional: true,
      addOns: { ...EMPTY_ADD_ONS, italic: true },
    })
    expect(line).toMatchObject({ kind: 'linePrefix', marker: '// ', name: 'Note', buttonName: 'N', style: 'qt-chat-ooc' })
    expect(tag).toMatchObject({ kind: 'tagPrefix', tagOpen: '<', tagClose: '>', tokenPattern: '[A-Z]+' })
    expect(bare.tokenPattern).toBe(DEFAULT_TAG_TOKEN_PATTERN)
  })

  it('round-trips every kind unchanged', () => {
    const template = stored({
      delimiters: [WRAP, PAIR, LINE, TAG],
      narrationDelimiters: ['[', ']'],
      unmarkedStyle: { style: 'qt-roleplay-quiet' },
    })
    expect(templatePayload(templateToFormData(template, 'Stored'))).toStrictEqual({
      name: 'Stored',
      description: '',
      systemPrompt: 'Write well.',
      narrationDelimiters: ['[', ']'],
      delimiters: [WRAP, PAIR, LINE, TAG],
      unmarkedStyle: { style: 'qt-roleplay-quiet' },
      markdownAsterisks: true,
    })
  })
})

describe('templatePayload', () => {
  it('sends what was typed and ticked', () => {
    expect(
      templatePayload(form({ name: 'N', description: 'D', systemPrompt: 'P', markdownAsterisks: false })),
    ).toMatchObject({ name: 'N', description: 'D', systemPrompt: 'P', markdownAsterisks: false })
  })

  it('sends the narration as chosen', () => {
    expect(templatePayload(form()).narrationDelimiters).toBe('*')
    expect(templatePayload(form({ narrationDelimiterMode: 'pair', narrationOpen: '[', narrationClose: ']' })).narrationDelimiters)
      .toEqual(['[', ']'])
    expect(templatePayload(form({ narrationDelimiterMode: 'none' })).narrationDelimiters).toBeNull()
  })

  it('drops rows with no name or button, trims, and gives a blank style the narration’s', () => {
    const sent = templatePayload(
      form({
        delimiters: [
          row({ name: '  ' }),
          row({ buttonName: ' ' }),
          row({ name: ' Aside ', buttonName: ' As ', style: '  ', delimiterOpen: '~', delimiterClose: '!' }),
        ],
      }),
    ).delimiters
    expect(sent).toStrictEqual([
      { kind: 'wrap', name: 'Aside', buttonName: 'As', delimiters: '~', style: 'qt-chat-narration' },
    ])
  })

  it('leaves out a blank token pattern', () => {
    const [tag] = templatePayload(form({ delimiters: [row({ kind: 'tagPrefix', tokenPattern: '  ' })] })).delimiters
    expect(tag).toMatchObject({ kind: 'tagPrefix', open: '[', close: ']' })
    expect((tag as { tokenPattern?: string }).tokenPattern).toBeUndefined()
  })

  it.each([
    { bold: true },
    { italic: true },
    { reverse: true },
    { underline: 'solid' },
    { border: 'solid' },
    { font: 'mono' },
  ])('keeps a flourish of %j, on a row and on unmarked text', (flourish) => {
    const addOns = { ...EMPTY_ADD_ONS, ...flourish } as DelimiterFormEntry['addOns']
    const sent = templatePayload(form({ delimiters: [row({ addOns })], unmarkedEnabled: true, unmarkedAddOns: addOns }))
    expect(sent.delimiters[0].addOns).toEqual(addOns)
    expect(sent.unmarkedStyle).toEqual({ style: 'qt-roleplay-plain', addOns })
  })

  it('sends unmarked text’s style only when wanted, plain when blank', () => {
    expect(templatePayload(form({ unmarkedStyle: 'qt-roleplay-quiet' })).unmarkedStyle).toBeNull()
    expect(templatePayload(form({ unmarkedEnabled: true, unmarkedStyle: '  ' })).unmarkedStyle).toStrictEqual({
      style: 'qt-roleplay-plain',
    })
  })
})

describe('withFormattingHint', () => {
  it('appends a paragraph drafted from the rows and narration', () => {
    const next = withFormattingHint(
      form({ systemPrompt: 'Write well.', delimiters: [row({ delimiterOpen: '~', delimiterClose: '~' })] }),
    )
    expect(next.systemPrompt.startsWith('Write well.\n\n[FORMATTING GUIDE]')).toBe(true)
    expect(next.systemPrompt).toContain('- Aside: wrap in ~…~')
    expect(next.systemPrompt).toContain('- Narration and action: wrap in *…*')
    expect(next.systemPrompt).not.toContain('double asterisks')
  })

  it('starts an empty prompt with it, and passes the asterisk choice on', () => {
    const next = withFormattingHint(form({ systemPrompt: '  ', markdownAsterisks: false }))
    expect(next.systemPrompt.startsWith('  [FORMATTING GUIDE]')).toBe(true)
    expect(next.systemPrompt).toContain('double asterisks')
  })

  it('leaves the form alone when there is nothing to say', () => {
    const data = form({ narrationDelimiterMode: 'pair', narrationOpen: '', narrationClose: '' })
    const unmarked = form({ narrationDelimiterMode: 'single', narrationOpen: '' })
    expect(withFormattingHint(unmarked)).toBe(unmarked)
    expect(withFormattingHint(data).systemPrompt).toContain('[FORMATTING GUIDE]')
  })
})

describe('withDelimiterField', () => {
  it('changes one field and leaves the row it was given alone', () => {
    const before = row()
    expect(withDelimiterField(before, 'name', 'Other').name).toBe('Other')
    expect(before.name).toBe('Aside')
  })

  it('mirrors the opener to the closer in single mode only', () => {
    expect(withDelimiterField(row(), 'delimiterOpen', '~').delimiterClose).toBe('~')
    expect(withDelimiterField(row({ delimiterMode: 'pair', delimiterClose: ']' }), 'delimiterOpen', '[[').delimiterClose).toBe(
      ']',
    )
  })

  it('makes the closer match when switched to single', () => {
    const pair = row({ delimiterMode: 'pair', delimiterOpen: '<', delimiterClose: '>' })
    expect(withDelimiterField(pair, 'delimiterMode', 'single').delimiterClose).toBe('<')
    expect(withDelimiterField(row({ delimiterOpen: '<', delimiterClose: '>' }), 'delimiterMode', 'pair').delimiterClose).toBe(
      '>',
    )
  })

  it('seeds a blank token pattern on becoming a tag prefix, keeping a written one', () => {
    expect(withDelimiterField(row({ tokenPattern: ' ' }), 'kind', 'tagPrefix').tokenPattern).toBe(DEFAULT_TAG_TOKEN_PATTERN)
    expect(withDelimiterField(row({ tokenPattern: 'X+' }), 'kind', 'tagPrefix').tokenPattern).toBe('X+')
    expect(withDelimiterField(row({ tokenPattern: '' }), 'kind', 'linePrefix').tokenPattern).toBe('')
  })
})
