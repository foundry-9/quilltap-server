/**
 * `CharPickerPanel` — the Recently used row against the REAL committed emoji
 * dataset.
 *
 * Emoji dataset v2 (emojibase-data 18) dropped a redundant trailing U+FE0F
 * from 152 emoji. A recents list saved before that still spells them the old
 * way; the row must keep showing them, once each.
 */

import React from 'react'
import { render, screen, within } from '@testing-library/react'
import type { LexicalEditor } from 'lexical'

import { CharPickerPanel } from '@/components/chat/char-insert/CharPickerPanel'
import { EMOJI_PROFILE } from '@/lib/char-insert/profiles/emoji'
import { buildIndex } from '@/lib/char-insert/search'
import type { CharProfile } from '@/lib/char-insert/types'

import datasetPayload from '../../../../../public/emoji/emoji-index.v2.json'

const VS16 = '\uFE0F'
const index = buildIndex(datasetPayload)

/** The dataset's own characters, spelled by lookup so no invisible code point is transcribed. */
const charOf = (alias: string) =>
  (datasetPayload.emoji as { c: string; s: string[] }[]).find((entry) => entry.s.includes(alias))!.c
const THUMBSUP = charOf('thumbsup')
const SMILE = charOf('smile')

const profile: CharProfile = {
  ...EMOJI_PROFILE,
  loader: { ...EMOJI_PROFILE.loader, getLoaded: () => index, load: async () => index },
}

function recentCells(): string[] {
  const group = screen.getByText('Recently used').closest('[role="rowgroup"]') as HTMLElement
  return within(group)
    .getAllByRole('gridcell')
    .map((cell) => cell.textContent ?? '')
}

function renderWithRecents(recents: string[]) {
  window.localStorage.setItem(EMOJI_PROFILE.recentsStorageKey, JSON.stringify(recents))
  render(<CharPickerPanel profile={profile} onClose={jest.fn()} editor={{} as LexicalEditor} />)
}

describe('CharPickerPanel — recents saved from an older dataset', () => {
  afterEach(() => {
    window.localStorage.clear()
  })

  it('the dataset spells the thumbs-up without a trailing U+FE0F', () => {
    expect(THUMBSUP.endsWith(VS16)).toBe(false)
  })

  it('shows a recent saved with the trailing U+FE0F the dataset has dropped', () => {
    renderWithRecents([THUMBSUP + VS16, SMILE])
    expect(recentCells()).toEqual([THUMBSUP, SMILE])
  })

  it('shows the emoji once when both spellings were saved', () => {
    renderWithRecents([THUMBSUP, SMILE, THUMBSUP + VS16])
    expect(recentCells()).toEqual([THUMBSUP, SMILE])
  })

  it('still drops a recent the dataset does not have', () => {
    renderWithRecents(['not-an-emoji', SMILE])
    expect(recentCells()).toEqual([SMILE])
  })
})
