/**
 * The Disguises library (docs/developer/features/complete/disguises.md, "The library"):
 *
 *  - deleting a disguise says in its confirmation how many letters are
 *    waiting for it, and deletes through the disguise's own shelf;
 *  - *Copy from a Character…* posts `copy-from-character` with the chosen
 *    character, the new name and the folder, and hands the copy on;
 *  - the panel lists a shelf's disguises with their chips and opens *Copy
 *    from a Character…* from its footer;
 *  - the layout-level dialog opens on the shelf its opener names.
 */

import React from 'react'
import { act, fireEvent, renderHook, screen, waitFor, within } from '@testing-library/react'
import { createQueryWrapper, renderWithQuery } from '../../../helpers/renderWithQuery'
import { deleteDisguiseMessage, useDisguiseActions } from '@/components/disguises/hooks/useDisguiseActions'
import { CopyFromCharacterDialog } from '@/components/disguises/CopyFromCharacterDialog'
import {
  DisguisesControlDialog,
  DisguisesPanel,
} from '@/components/disguises/disguises-control-dialog'
import { itemContainerForContext } from '@/components/providers/item-dialog-provider'
import { DisguisesDialogProvider, useDisguisesDialog } from '@/components/providers/disguises-dialog-provider'
import type { DisguiseWithOrigin } from '@/lib/schemas/disguise.types'
import type { DisguiseActions } from '@/components/disguises/hooks/useDisguiseActions'

jest.mock('@/lib/toast', () => ({ showErrorToast: jest.fn(), showSuccessToast: jest.fn() }))
jest.mock('@/lib/alert', () => ({ showConfirmation: jest.fn(async () => true), showAlert: jest.fn() }))

const T = '2026-12-02T00:00:00.000Z'
const PROJECT_ID = '6f9619ff-8b86-4011-b42d-00c04fc964ff'
const CHARACTER_ID = '11111111-1111-4111-8111-111111111111'

function disguise(id: string, name: string, fields: Partial<DisguiseWithOrigin> = {}): DisguiseWithOrigin {
  return {
    id,
    name,
    aliases: [],
    pronouns: null,
    age: null,
    physicalPrompts: {},
    humanoid: true,
    outfit: [],
    imageFileId: null,
    metadata: {},
    archivedAt: null,
    createdAt: T,
    updatedAt: T,
    identity: null,
    description: null,
    physicalDescription: null,
    wearerNotes: null,
    folder: '',
    origin: { scope: 'project', id: PROJECT_ID, name: 'Ashfall' },
    ...fields,
  }
}

const ORLOV = disguise('00000000-0000-4000-8000-0000000000d1', 'Count Orlov', {
  aliases: ['the Count'],
  identity: 'A Russian count in exile.',
})
const STEAM = disguise('00000000-0000-4000-8000-0000000000d2', 'The Voice in the Pipes', { humanoid: false })

const requests: Array<{ url: string; method: string; body: unknown }> = []

function respond(letters: unknown[] = []) {
  requests.length = 0
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    requests.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined })
    const body = (): unknown => {
      if (url.includes('action=held-mail')) return { letters }
      if (url.includes('action=folders')) return { folders: [] }
      if (url.includes('action=copy-from-character')) return { disguise: { ...ORLOV, name: 'Mr Smith' } }
      if (url.startsWith('/api/v1/characters?') || url === '/api/v1/characters') {
        return { characters: [{ id: CHARACTER_ID, name: 'Vivienne' }] }
      }
      if (url.startsWith(`/api/v1/projects/${PROJECT_ID}/disguises`) && method === 'GET') return { disguises: [ORLOV, STEAM] }
      if (url.startsWith('/api/v1/disguises') && method === 'GET') return { disguises: [] }
      return { success: true }
    }
    return { ok: true, status: 200, json: async () => body() }
  }) as unknown as typeof fetch
}

const realFetch = global.fetch
beforeEach(() => respond())
afterAll(() => {
  global.fetch = realFetch
})

describe('deleting a disguise', () => {
  it('words the confirmation by the letters waiting', () => {
    expect(deleteDisguiseMessage('Orlov', 0)).toMatch(/No letters are waiting/)
    expect(deleteDisguiseMessage('Orlov', 1)).toMatch(/One letter is waiting for it/)
    expect(deleteDisguiseMessage('Orlov', 3)).toMatch(/3 letters are waiting for it, and will be destroyed unread/)
    expect(deleteDisguiseMessage('Orlov', null)).toMatch(/Any letters waiting/)
  })

  it('counts the letters before it asks, then deletes on the disguise’s own shelf', async () => {
    respond([
      { id: 'l1', fromName: 'Lady Agatha', sentAt: T, body: '…' },
      { id: 'l2', fromName: 'Jeeves', sentAt: T, body: '…' },
    ])
    const requestConfirmation = jest.fn(async () => true)
    const { wrapper } = createQueryWrapper()
    const { result } = renderHook(
      () => useDisguiseActions({ container: { scope: 'general', id: null }, requestConfirmation, requestAlert: jest.fn() }),
      { wrapper },
    )
    await act(async () => {
      await result.current.remove(ORLOV)
    })
    expect(requestConfirmation).toHaveBeenCalledWith(
      expect.objectContaining({ body: expect.stringMatching(/2 letters are waiting for it/), confirmLabel: 'Delete disguise', tone: 'danger' }),
    )
    expect(requests).toContainEqual({
      url: `/api/v1/projects/${PROJECT_ID}/disguises/${ORLOV.id}?action=held-mail`,
      method: 'GET',
      body: undefined,
    })
    expect(requests).toContainEqual({
      url: `/api/v1/projects/${PROJECT_ID}/disguises/${ORLOV.id}`,
      method: 'DELETE',
      body: undefined,
    })
  })

  it('sends nothing when the confirmation is declined', async () => {
    const { wrapper } = createQueryWrapper()
    const { result } = renderHook(
      () => useDisguiseActions({ container: null, requestConfirmation: jest.fn(async () => false), requestAlert: jest.fn() }),
      { wrapper },
    )
    await act(async () => {
      await result.current.remove(ORLOV)
    })
    expect(requests.some((r) => r.method === 'DELETE')).toBe(false)
  })
})

describe('Copy from a Character…', () => {
  it('posts the character, the new name and the folder, and hands the copy on', async () => {
    const copyFromCharacter = jest.fn(async () => ({ ...ORLOV, name: 'Mr Smith' }))
    const onCopied = jest.fn()
    renderWithQuery(
      <CopyFromCharacterDialog
        container={{ scope: 'project', id: PROJECT_ID }}
        containerLabel="Ashfall"
        folder="Aliases"
        characters={[{ id: CHARACTER_ID, name: 'Vivienne' }]}
        actions={{ mutations: { copyFromCharacter } as unknown as DisguiseActions['mutations'] }}
        onClose={jest.fn()}
        onCopied={onCopied}
      />,
    )
    const dialog = screen.getByRole('dialog')
    const copy = within(dialog).getByRole('button', { name: 'Copy' })
    expect(copy).toBeDisabled()
    fireEvent.change(within(dialog).getByLabelText('Character'), { target: { value: CHARACTER_ID } })
    fireEvent.change(within(dialog).getByLabelText('New name (optional)'), { target: { value: ' Mr Smith ' } })
    fireEvent.click(copy)
    await waitFor(() => expect(onCopied).toHaveBeenCalledWith(expect.objectContaining({ name: 'Mr Smith' })))
    expect(copyFromCharacter).toHaveBeenCalledWith(
      { scope: 'project', id: PROJECT_ID },
      { characterId: CHARACTER_ID, name: 'Mr Smith', folder: 'Aliases' },
    )
  })
})

describe('the panel', () => {
  it("lists a shelf's disguises and opens Copy from a Character from the footer", async () => {
    renderWithQuery(<DisguisesPanel container={{ scope: 'project', id: PROJECT_ID }} />)
    const rows = await screen.findAllByTestId('disguise-row', {}, { timeout: 4000 })
    expect(rows).toHaveLength(2)
    expect(within(rows[0]).getByText('Count Orlov')).toBeInTheDocument()
    expect(within(rows[0]).getByText('also the Count')).toBeInTheDocument()
    expect(within(rows[1]).getByText('no body to draw')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Copy from a Character…' }))
    const dialog = await screen.findByRole('dialog', { name: 'Copy from a Character' })
    await waitFor(() => expect(within(dialog).getByRole('option', { name: 'Vivienne' })).toBeInTheDocument(), { timeout: 4000 })
  })
})

describe('the layout-level dialog', () => {
  it('opens on the shelf its opener names, General when none', async () => {
    expect(itemContainerForContext(null)).toEqual({ scope: 'general', id: null })
    // A context naming only a chat, which the current context type no longer carries.
    const CHAT_ONLY_CONTEXT = { chatId: 'x' } as unknown as Parameters<typeof itemContainerForContext>[0]
    expect(itemContainerForContext(CHAT_ONLY_CONTEXT)).toEqual({ scope: 'general', id: null })
    expect(itemContainerForContext({ groupId: 'g' })).toEqual({ scope: 'group', id: 'g' })
    expect(itemContainerForContext({ characterId: 'c', projectId: 'p' })).toEqual({ scope: 'character', id: 'c' })

    function Opener() {
      const dialog = useDisguisesDialog()
      return <button type="button" onClick={() => dialog.open({ projectId: PROJECT_ID })}>Open</button>
    }
    renderWithQuery(
      <DisguisesDialogProvider>
        <Opener />
        <DisguisesControlDialog />
      </DisguisesDialogProvider>,
    )
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Open' }))
    const dialog = await screen.findByRole('dialog', { name: 'Disguises' })
    await waitFor(() => expect(within(dialog).getAllByTestId('disguise-row')).toHaveLength(2), { timeout: 4000 })
  })
})
