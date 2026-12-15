/**
 * #650 — on the character page's physical description, each `n/max` counter
 * was drawn above its editor, right under the previous field, so every count
 * read as the field above's; and the group note ("Physical Description") was a
 * `<label>` with no control, which read as an empty field. Each counter now
 * follows its own editor, and the note is a paragraph.
 */

import React from 'react'
import { screen } from '@testing-library/react'
import { renderWithQuery } from '@/__tests__/helpers/renderWithQuery'
import { AutosaveEngine } from '@/lib/autosave/autosave-engine'
import { CharacterPageContext, type CharacterPageContextValue } from '@/app/aurora/[id]/CharacterPageContext'
import { PhysicalDescriptionCard } from '@/app/aurora/[id]/cards/PhysicalDescriptionCard'
import { validateCharacterDraft } from '@/components/characters/hooks/useCharacterAutosave'
import type { Character } from '@/components/characters/types'

jest.mock('@/components/markdown-editor/MarkdownLexicalEditor', () => ({
  __esModule: true,
  default: ({ value, onChange, ariaLabel }: { value: string; onChange: (v: string) => void; ariaLabel: string }) => (
    <textarea aria-label={ariaLabel} value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}))

const HEAD = 'a'.repeat(157)

const character = {
  id: 'c1',
  name: 'Odile',
  scenarios: [],
  systemPrompts: [],
  aliases: [],
  physicalDescription: { humanoid: true, headAndShouldersPrompt: HEAD },
} as unknown as Character

function renderCard() {
  const engine = new AutosaveEngine({ save: jest.fn().mockResolvedValue(undefined), validate: validateCharacterDraft })
  const value: CharacterPageContextValue = {
    characterId: 'c1',
    character,
    autosave: { engine, saveNow: jest.fn().mockResolvedValue(true), run: jest.fn(), patchCache: jest.fn(), refreshListsFor: jest.fn(), flush: jest.fn() },
    readOnly: false,
    externalToken: 0,
    reload: jest.fn(),
    stats: null,
    groups: [],
    vault: null,
    profiles: [],
    userControlledCharacters: [],
    defaultPartnerId: null,
    defaultPartnerName: null,
    goToSection: jest.fn(),
  }
  return renderWithQuery(
    <CharacterPageContext.Provider value={value}>
      <PhysicalDescriptionCard />
    </CharacterPageContext.Provider>,
  )
}

/** True when `a` comes before `b` in document order. */
function precedes(a: Node, b: Node): boolean {
  return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
}

describe('physical description counters and group note (#650)', () => {
  it('draws each counter after its own editor, before the next field', () => {
    renderCard()
    const card = document.getElementById('physical-description')!
    const head = screen.getByLabelText('Head & Shoulders')
    const short = screen.getByLabelText('Short Prompt')
    const headCount = screen.getByText('157/500')
    const shortCount = screen.getByText('0/350')

    expect(precedes(head, headCount)).toBe(true)
    expect(precedes(headCount, short)).toBe(true)
    expect(precedes(short, shortCount)).toBe(true)

    // No counter sits between the group note and the first editor.
    const note = screen.getByText('Physical Description')
    const between = Array.from(card.querySelectorAll('span')).filter(
      (el) => /^\d+\/\d+$/.test(el.textContent ?? '') && precedes(note, el) && precedes(el, head),
    )
    expect(between).toHaveLength(0)
  })

  it('renders the group note as a paragraph, not a label with no control', () => {
    renderCard()
    const note = screen.getByText('Physical Description')
    expect(note.tagName).toBe('P')
    expect(note.closest('label')).toBeNull()
    // The fields keep their labels.
    expect(screen.getByLabelText('Head & Shoulders')).toBeTruthy()
  })
})
