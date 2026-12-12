/**
 * The character page's save model, as a grep-test (§4 of the unification
 * spec): a control saves itself, a modal has a Save button, nothing else does.
 *
 * Under app/aurora/[id]/ no component submits a <form>, and a button whose
 * label is "Save" appears only inside a modal (a file that renders BaseModal).
 */

import { readSourceFiles } from '../../../helpers/source-tree'

describe('character page save model', () => {
  const files = readSourceFiles({ roots: ['app/aurora/[id]'], includeTests: true })

  it('finds the page sources', () => {
    expect(files.some((f) => f.rel.endsWith('CharacterPage.tsx'))).toBe(true)
  })

  it('has no <form onSubmit> anywhere on the page', () => {
    const offenders = files.filter((f) => /<form[^>]*onSubmit/.test(f.text)).map((f) => f.rel)
    expect(offenders).toEqual([])
  })

  it('shows a "Save" button only inside a modal', () => {
    const saveButton = />\s*(\{[^}]*\?\s*'Saving…'\s*:\s*)?'?Save( changes| Character)?'?\s*\}?\s*<\/button>/
    const offenders = files
      .filter((f) => saveButton.test(f.text) && !/<BaseModal\b/.test(f.text))
      .map((f) => f.rel)
    expect(offenders).toEqual([])
  })
})

/**
 * The client sends intent; the server owns the rules (D11 of
 * refactor-character-repository-and-vault.md). The page and the character
 * components used to re-derive which prompt is the default, mint
 * physical-description ids, and send whole scenario arrays — each a copy of a
 * server rule that could (and, for scenarios, did — #150) drift.
 */
describe('the client re-derives no server rule', () => {
  const clientFiles = readSourceFiles({
    roots: ['app/aurora', 'components/characters', 'components/chat/CreateNPCDialog.tsx'],
    includeTests: true,
  }).filter((f) => !f.rel.includes('__tests__'))

  it('derives no default prompt: no first-is-default, no column-then-flag-then-first chain', () => {
    const patterns = [
      /isDefault:\s*[^,\n}]*length\s*===\s*0/, // "the first prompt is the default"
      /defaultSystemPromptId\)\??\.content\s*\?\?/, // the resolution order, by hand
      /systemPrompts\?*\.\[0\]/, // "else the first prompt"
      /resolveDefaultSystemPrompt/, // the server's resolver, borrowed
    ]
    const offenders = clientFiles.filter((f) => patterns.some((p) => p.test(f.text))).map((f) => f.rel)
    expect(offenders).toEqual([])
  })

  it('never sends a whole scenarios or systemPrompts array through the character PUT', () => {
    const offenders = clientFiles
      .filter((f) => /(mainUpdates|updatePayload|body)\.(scenarios|systemPrompts)\s*=/.test(f.text))
      .map((f) => f.rel)
    expect(offenders).toEqual([])
  })

  it('never mints a physical description id', () => {
    const offenders = clientFiles
      .filter((f) =>
        /physicalDescription[\s\S]{0,200}id:\s*crypto\.randomUUID\(\)|id:\s*stored\?\.id\s*\?\?\s*crypto\.randomUUID\(\)/.test(f.text),
      )
      .map((f) => f.rel)
    expect(offenders).toEqual([])
  })
})
