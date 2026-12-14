/**
 * #516 — the scenario editor on the character page keeps what was typed when a
 * stray click lands on the backdrop. The editor is mounted only while open, so
 * before the `dirty` guard the draft was gone.
 */

import React from 'react'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import { createTestQueryClient } from '@/__tests__/helpers/renderWithQuery'
import { clickBackdrop } from '@/__tests__/helpers/dialog-draft'
import { AutosaveEngine } from '@/lib/autosave/autosave-engine'
import { CharacterPageContext, type CharacterPageContextValue } from '@/app/aurora/[id]/CharacterPageContext'
import { ScenariosCard } from '@/app/aurora/[id]/cards/ScenariosCard'
import { validateCharacterDraft } from '@/components/characters/hooks/useCharacterAutosave'
import type { Character } from '@/components/characters/types'

jest.mock('@/components/markdown-editor/MarkdownLexicalEditor', () => ({
  __esModule: true,
  default: ({ value, onChange, ariaLabel }: { value: string; onChange: (v: string) => void; ariaLabel: string }) => (
    <textarea aria-label={ariaLabel} value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}))

const character: Character = { id: 'c1', name: 'Odile', scenarios: [], systemPrompts: [], aliases: [] }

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
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <CharacterPageContext.Provider value={value}>
        <ScenariosCard />
      </CharacterPageContext.Provider>
    </QueryClientProvider>,
  )
}

describe('character page scenario editor: typed work survives a backdrop click (#516)', () => {
  it('keeps the draft open after a mousedown on the overlay', () => {
    renderCard()
    fireEvent.click(screen.getByRole('button', { name: '+ Add Scenario' }))
    const dialog = screen.getByRole('dialog', { name: 'Add scenario' })
    fireEvent.change(within(dialog).getByLabelText('Title'), { target: { value: 'The night ferry' } })
    fireEvent.change(within(dialog).getByLabelText('Scenario content'), {
      target: { value: 'Fog on the crossing; the engines stop mid-channel.' },
    })

    clickBackdrop(dialog)

    const still = screen.getByRole('dialog', { name: 'Add scenario' })
    expect(within(still).getByLabelText('Title')).toHaveValue('The night ferry')
    expect(within(still).getByLabelText('Scenario content')).toHaveValue(
      'Fog on the crossing; the engines stop mid-channel.',
    )
  })

  it('an untouched dialog still closes on the backdrop', async () => {
    renderCard()
    fireEvent.click(screen.getByRole('button', { name: '+ Add Scenario' }))
    clickBackdrop(screen.getByRole('dialog', { name: 'Add scenario' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })
})
