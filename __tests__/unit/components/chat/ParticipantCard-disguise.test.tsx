/**
 * A disguised seat's participant card: the name the room knows, "W, in
 * disguise" beneath it with the mask badge, the mask placeholder while the
 * disguise has no portrait, and the mask button that opens "A Change of Face".
 * The overlay comes from the chat's ledger; the card still holds the real
 * character.
 */

import { describe, it, expect } from '@jest/globals'
import { screen, fireEvent } from '@testing-library/react'
import React from 'react'
import { renderWithQuery as render } from '../../../helpers/renderWithQuery'
import { ParticipantCard } from '@/components/chat/ParticipantCard'
import type { ParticipantData } from '@/lib/chat/turn-manager/types'
import { DisguiseOverlayProvider } from '@/components/disguises/disguise-overlay-context'
import { buildDisguiseOverlay } from '@/lib/hooks/use-disguise-ledger'
import type { ChatDisguiseTimelineRow } from '@/lib/schemas/chat-disguise-timeline.types'

jest.mock('@/components/ui/Avatar', () => ({
  __esModule: true,
  default: function MockAvatar({ name, src }: { name: string; src?: unknown }) {
    return <div data-testid="avatar" data-name={name} data-src={typeof src === 'string' ? src : 'object'} />
  },
}))

const participant: ParticipantData = {
  id: 'seat-1',
  type: 'CHARACTER',
  displayOrder: 1,
  isActive: true,
  character: { id: 'char-1', name: 'Wilhelmina', title: 'Adventuress', avatarUrl: '/w.png', talkativeness: 0.5, defaultImage: null },
}

function onRow(portraitImageId: string | null): ChatDisguiseTimelineRow {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    chatId: '22222222-2222-4222-8222-222222222222',
    participantId: 'seat-1',
    characterId: 'char-1',
    entryIndex: 0,
    effectiveAt: '2026-12-01T10:00:00.000Z',
    kind: 'on',
    disguiseId: '33333333-3333-4333-8333-333333333333',
    disguiseName: 'Count Orlov',
    snapshot: {
      disguiseId: '33333333-3333-4333-8333-333333333333',
      name: 'Count Orlov',
      aliases: [],
      pronouns: null,
      age: null,
      identity: null,
      description: null,
      physicalDescription: null,
      physicalPrompts: {},
      humanoid: true,
      wearerNotes: null,
      outfit: [],
      portraitImageId,
      source: null,
      takenAt: '2026-12-01T10:00:00.000Z',
    },
    announcement: 'swap',
    knownTo: [],
    outfitEntryBefore: null,
    sourceMountPointId: null,
    sourcePath: null,
    hostMessageId: null,
    source: 'operator',
    createdAt: '2026-12-01T10:00:00.000Z',
  }
}

function renderCard(rows: ChatDisguiseTimelineRow[], portraitUrls: Record<string, string | null> = {}, onDisguise = jest.fn()) {
  render(
    <DisguiseOverlayProvider value={buildDisguiseOverlay(rows, portraitUrls)}>
      <ParticipantCard
        participant={participant}
        isCurrentTurn={false}
        queuePosition={0}
        isGenerating={false}
        onNudge={jest.fn()}
        onQueue={jest.fn()}
        onDequeue={jest.fn()}
        onDisguise={onDisguise}
      />
    </DisguiseOverlayProvider>,
  )
  return onDisguise
}

describe('ParticipantCard in disguise', () => {
  it('shows the real character when nobody is disguised', () => {
    renderCard([])
    expect(screen.getByText('Wilhelmina')).toBeTruthy()
    expect(screen.queryByTestId('participant-disguise-wearer')).toBeNull()
  })

  it('names the seat by its disguise, with the wearer beneath and the portrait', () => {
    const portrait = '44444444-4444-4444-8444-444444444444'
    renderCard([onRow(portrait)], { [portrait]: '/orlov.png' })
    expect(screen.getByText('Count Orlov')).toBeTruthy()
    expect(screen.getByTestId('participant-disguise-wearer').textContent).toContain('Wilhelmina, in disguise')
    expect(screen.getByTestId('avatar').getAttribute('data-src')).toBe('/orlov.png')
    expect(screen.queryByText('Adventuress')).toBeNull()
  })

  it('draws the mask placeholder while the disguise has no portrait', () => {
    renderCard([onRow(null)])
    expect(screen.queryByTestId('avatar')).toBeNull()
    expect(screen.getByRole('img', { name: 'Count Orlov: no portrait yet' })).toBeTruthy()
  })

  it('opens the change of face from the mask button', () => {
    const onDisguise = renderCard([])
    fireEvent.click(screen.getByRole('button', { name: 'A change of face for Wilhelmina' }))
    expect(onDisguise).toHaveBeenCalledWith('seat-1')
  })
})
