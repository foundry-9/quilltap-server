/**
 * The character page's save model, as a grep-test (§4 of the unification
 * spec): a control saves itself, a modal has a Save button, nothing else does.
 *
 * Under `web/src/app/surfaces/character/` no component submits a `<form>`, and
 * a button whose label is "Save" appears only inside a modal (a file that
 * draws `<qt-modal>` or `<qt-wizard-modal>`).
 */

import { readSourceFiles } from '../../helpers/source-tree'

const SURFACES = 'web/src/app/surfaces'

const FORM_SUBMIT = /<form\b|\(ngSubmit\)/
const SAVE_BUTTON = />\s*(\{\{[^}]*\?\s*'Saving…'\s*:\s*)?'?Save( changes| Character)?'?\s*(\}\})?\s*<\/button>/

describe('character page save model', () => {
  const files = readSourceFiles({ roots: [`${SURFACES}/character`] })

  it('finds the page sources', () => {
    expect(files.map((f) => f.rel)).toContain(`${SURFACES}/character/character-page.ts`)
  })

  it('has no form that submits anywhere on the page', () => {
    expect(files.filter((f) => FORM_SUBMIT.test(f.text)).map((f) => f.rel)).toEqual([])
  })

  it('shows a "Save" button only inside a modal', () => {
    const offenders = files.filter((f) => SAVE_BUTTON.test(f.text) && !/<qt-(wizard-)?modal\b/.test(f.text)).map((f) => f.rel)
    expect(offenders).toEqual([])
  })

  it('would catch both', () => {
    expect(FORM_SUBMIT.test('<form (submit)="save($event)">')).toBe(true)
    expect(SAVE_BUTTON.test('<button type="button" (click)="save()">Save</button>')).toBe(true)
    expect(SAVE_BUTTON.test("<button type=\"button\">{{ saving() ? 'Saving…' : 'Save' }}</button>")).toBe(true)
    expect(SAVE_BUTTON.test('<button type="button">Saved prompts</button>')).toBe(false)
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
    roots: [`${SURFACES}/aurora`, `${SURFACES}/character`, `${SURFACES}/character-new`, `${SURFACES}/salon-room`],
  })
  const offenders = (...patterns: RegExp[]) => clientFiles.filter((f) => patterns.some((p) => p.test(f.text))).map((f) => f.rel)

  it('derives no default prompt: no first-is-default, no column-then-flag-then-first chain', () => {
    expect(
      offenders(
        /isDefault:\s*[^,\n}]*length\s*===\s*0/, // "the first prompt is the default"
        /defaultSystemPromptId\)\??\.content\s*\?\?/, // the resolution order, by hand
        /systemPrompts\?*\.\[0\]/, // "else the first prompt"
        /resolveDefaultSystemPrompt/, // the server's resolver, borrowed
      ),
    ).toEqual([])
  })

  it('never sends a whole scenarios or systemPrompts array through the character PUT', () => {
    expect(offenders(/(mainUpdates|updatePayload|body)\.(scenarios|systemPrompts)\s*=/)).toEqual([])
  })

  it('never mints a physical description id', () => {
    expect(
      offenders(/physicalDescription[\s\S]{0,200}id:\s*(?:crypto\.randomUUID|clientUuid)\(\)|id:\s*stored\?\.id\s*\?\?\s*(?:crypto\.randomUUID|clientUuid)\(\)/),
    ).toEqual([])
  })
})
