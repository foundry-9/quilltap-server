/**
 * The Aurora character header draws a character's groups through the one
 * membership badge (`GroupMembershipBadge`), the same the home page's portrait
 * card draws: a link to the group, described by a Quilltap tooltip, never a
 * native `title`.
 */

import { render, screen, fireEvent, act } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import { createTestQueryClient } from '@/__tests__/helpers/renderWithQuery'
import { AutosaveEngine } from '@/lib/autosave/autosave-engine'
import { CharacterPageContext, type CharacterPageContextValue } from '@/app/aurora/[id]/CharacterPageContext'
import { CharacterHeader, type CharacterHeaderProps } from '@/app/aurora/[id]/CharacterHeader'
import type { Character } from '@/components/characters/types'

jest.mock('@/components/item-browser/ItemActionMenu', () => ({ ItemActionMenu: () => null }))

const character: Character = { id: 'c1', name: 'Ada', scenarios: [], systemPrompts: [], aliases: [] }

const noop = () => {}
const handlers: CharacterHeaderProps = {
  avatarStyle: 'CIRCULAR' as CharacterHeaderProps['avatarStyle'],
  rehydrating: false,
  onBack: noop,
  onStartChat: noop,
  onChooseAvatar: noop,
  onUploadAvatar: noop,
  onGeneratePortrait: noop,
  onOpenWardrobe: noop,
  onOpenInventory: noop,
  onAIWizard: noop,
  onOptimize: noop,
  onExternalPrompt: noop,
  onExport: noop,
  onToggleNpc: noop,
  onToggleFavorite: noop,
  onArchive: noop,
  onRehydrate: noop,
  onDelete: noop,
}

function renderHeader(groups: CharacterPageContextValue['groups']) {
  const engine = new AutosaveEngine({ save: jest.fn().mockResolvedValue(undefined) })
  const value: CharacterPageContextValue = {
    characterId: 'c1',
    character,
    autosave: { engine, saveNow: jest.fn(), run: jest.fn(), patchCache: jest.fn(), refreshListsFor: jest.fn(), flush: jest.fn() },
    readOnly: false,
    externalToken: 0,
    reload: jest.fn(),
    stats: null,
    groups,
    vault: null,
    profiles: [],
    userControlledCharacters: [],
    defaultPartnerId: null,
    defaultPartnerName: null,
    goToSection: jest.fn(),
  } as CharacterPageContextValue
  return render(
    <QueryClientProvider client={createTestQueryClient()}>
      <CharacterPageContext.Provider value={value}>
        <CharacterHeader {...handlers} />
      </CharacterPageContext.Provider>
    </QueryClientProvider>,
  )
}

describe('CharacterHeader — group badges', () => {
  beforeEach(() => { jest.useFakeTimers() })
  afterEach(() => {
    act(() => { jest.runOnlyPendingTimers() })
    jest.useRealTimers()
  })

  it('draws each group as the shared badge, linking to the group, with no native title', () => {
    const { container } = renderHeader([
      { id: 'g-1', name: 'The Clockwork Society', description: 'Tinkerers of the invented kind.', color: '#336699', icon: '⚙️' },
      { id: 'g-2', name: 'Zeppelin Club', description: null, color: null, icon: null },
    ])

    const tags = container.querySelector('.qt-character-tags')!
    expect(tags.querySelectorAll('.qt-group-badge')).toHaveLength(2)
    expect(screen.getByRole('link', { name: 'The Clockwork Society' })).toHaveAttribute('href', '/aurora/groups/g-1')
    expect(tags.querySelectorAll('.qt-group-badge[title], .qt-group-badge [title]')).toHaveLength(0)
    expect(tags).not.toHaveTextContent('Manage')

    fireEvent.pointerEnter(screen.getByRole('link', { name: 'The Clockwork Society' }).closest('.qt-tooltip-anchor')!)
    act(() => { jest.advanceTimersByTime(300) })
    const bubble = screen.getByRole('tooltip', { hidden: true })
    expect(bubble).toHaveTextContent('Tinkerers of the invented kind.')
    expect(bubble).toHaveTextContent("Membership is managed on the group's page.")
  })
})
