/**
 * The disguise editor (docs/developer/features/complete/disguises.md, "The library"):
 *
 *  - a new disguise saves every outward field it was given — pronouns from
 *    the shared picker, a fixed age, the three texts, the image prompts, the
 *    humanoid switch, the outfit, the notes for the wearer;
 *  - a bad age or a half-filled custom pronoun set is refused before sending;
 *  - a `NAME_TAKEN` refusal is shown under the name;
 *  - the outfit picker offers the shelf's own wardrobe and General's, and a
 *    picked piece is kept by id and shown by title;
 *  - an existing disguise lists the letters waiting for it, and a letter can
 *    be discarded.
 */

import React from 'react'
import { screen, fireEvent, waitFor, within } from '@testing-library/react'
import { renderWithQuery } from '../../../helpers/renderWithQuery'
import { DisguiseEditor, parseDisguiseAge, cleanDisguisePronouns } from '@/components/disguises/disguise-editor'
import { DisguiseRequestError } from '@/lib/hooks/use-disguises'
import type { DisguiseWithOrigin } from '@/lib/schemas/disguise.types'
import type { DisguiseActions } from '@/components/disguises/hooks/useDisguiseActions'

jest.mock('@/lib/toast', () => ({ showErrorToast: jest.fn(), showSuccessToast: jest.fn() }))
jest.mock('@/lib/alert', () => ({ showConfirmation: jest.fn(async () => true), showAlert: jest.fn() }))

const T = '2026-12-02T00:00:00.000Z'
const PROJECT = { scope: 'project' as const, id: '6f9619ff-8b86-4011-b42d-00c04fc964ff' }

const ORLOV: DisguiseWithOrigin = {
  id: '00000000-0000-4000-8000-0000000000d1',
  name: 'Count Orlov',
  aliases: ['the Count'],
  pronouns: { subject: 'he', object: 'him', possessive: 'his' },
  age: 54,
  physicalPrompts: {},
  humanoid: true,
  outfit: [],
  imageFileId: null,
  metadata: {},
  archivedAt: null,
  createdAt: T,
  updatedAt: T,
  identity: 'A Russian count in exile.',
  description: null,
  physicalDescription: null,
  wearerNotes: null,
  folder: '',
  origin: { scope: 'project', id: PROJECT.id, name: 'Ashfall' },
}

const LETTERS = [
  { id: 'l1', fromName: 'Lady Agatha', sentAt: T, body: 'My dear Count, the tiara is missing.' },
  { id: 'l2', fromName: 'Jeeves', sentAt: T, body: 'Sir, the motor is at the door.' },
]

type Mutations = DisguiseActions['mutations']

function makeActions(overrides: Partial<Mutations> = {}): Pick<DisguiseActions, 'mutations'> {
  return {
    mutations: {
      create: jest.fn(async () => ORLOV),
      update: jest.fn(async () => ORLOV),
      ...overrides,
    } as unknown as Mutations,
  }
}

const requests: Array<{ url: string; method: string; body: unknown }> = []

function respond() {
  requests.length = 0
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    requests.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined })
    const body = (): unknown => {
      if (url.includes('action=folders')) return { folders: [] }
      if (url.includes('/images')) return { current: null, images: [] }
      if (url.includes('action=held-mail')) return { letters: LETTERS }
      if (url.includes('action=discard-held-mail')) return { discarded: 1 }
      if (url.startsWith('/api/v1/projects/') && url.includes('/wardrobe')) {
        return { wardrobeItems: [{ id: 'w-tails', title: 'White tie and tails', archivedAt: null }] }
      }
      if (url.startsWith('/api/v1/wardrobe')) {
        return {
          wardrobeItems: [
            { id: 'w-monocle', title: 'Monocle', archivedAt: null },
            { id: 'w-old', title: 'Moth-eaten cape', archivedAt: T },
          ],
        }
      }
      return {}
    }
    return { ok: true, status: 200, json: async () => body() }
  }) as unknown as typeof fetch
}

function renderEditor(disguise: DisguiseWithOrigin | null, actions = makeActions()) {
  const onSaved = jest.fn()
  renderWithQuery(
    <DisguiseEditor
      container={PROJECT}
      containerLabel="Ashfall"
      disguise={disguise}
      actions={actions}
      onClose={jest.fn()}
      onSaved={onSaved}
    />,
  )
  return { actions, onSaved }
}

const realFetch = global.fetch
beforeEach(() => respond())
afterAll(() => {
  global.fetch = realFetch
})

describe('pure helpers', () => {
  it('reads an age as a whole number, nothing, or no age at all', () => {
    expect(parseDisguiseAge('')).toBeNull()
    expect(parseDisguiseAge(' 54 ')).toBe(54)
    expect(parseDisguiseAge('fifty')).toBeUndefined()
    expect(parseDisguiseAge('4.5')).toBeUndefined()
  })

  it('cleans pronouns: none, whole, or refused when a part is missing', () => {
    expect(cleanDisguisePronouns(null)).toBeNull()
    expect(cleanDisguisePronouns({ subject: '', object: ' ', possessive: '' })).toBeNull()
    expect(cleanDisguisePronouns({ subject: 'xe ', object: 'xem', possessive: 'xyr' })).toEqual({
      subject: 'xe',
      object: 'xem',
      possessive: 'xyr',
    })
    expect(cleanDisguisePronouns({ subject: 'xe', object: '', possessive: 'xyr' })).toBeUndefined()
  })
})

describe('creating a disguise', () => {
  it('saves every outward field it was given', async () => {
    const { actions, onSaved } = renderEditor(null)
    const dialog = screen.getByRole('dialog')

    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Count Orlov' } })
    const aliases = within(dialog).getByLabelText('Aliases')
    fireEvent.change(aliases, { target: { value: 'the Count' } })
    fireEvent.keyDown(aliases, { key: 'Enter' })
    fireEvent.change(within(dialog).getByLabelText('Pronouns'), { target: { value: 'He/Him/His' } })
    fireEvent.change(within(dialog).getByLabelText('Age'), { target: { value: '54' } })
    fireEvent.change(within(dialog).getByLabelText(/^Identity/), { target: { value: 'A Russian count in exile.' } })
    fireEvent.change(within(dialog).getByLabelText('Short'), { target: { value: 'grey beard, sable coat' } })
    fireEvent.click(within(dialog).getByLabelText(/Has a body that can be drawn as one/))
    fireEvent.change(within(dialog).getByLabelText("Or type a piece's title"), { target: { value: 'Astrakhan hat' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }))
    fireEvent.change(within(dialog).getByLabelText(/^Notes for the wearer/), { target: { value: 'You roll your Rs.' } })

    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(actions.mutations.create).toHaveBeenCalledWith(PROJECT, {
      name: 'Count Orlov',
      aliases: ['the Count'],
      pronouns: { subject: 'he', object: 'him', possessive: 'his' },
      age: 54,
      identity: 'A Russian count in exile.',
      description: null,
      physicalDescription: null,
      physicalPrompts: { short: 'grey beard, sable coat' },
      humanoid: false,
      outfit: ['Astrakhan hat'],
      wearerNotes: 'You roll your Rs.',
      folder: '',
      metadata: {},
    })
  })

  it('refuses an age that is no number, and a half-filled custom pronoun set', async () => {
    const { actions } = renderEditor(null)
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Count Orlov' } })
    fireEvent.change(within(dialog).getByLabelText('Age'), { target: { value: 'ageless' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/whole number/)

    fireEvent.change(within(dialog).getByLabelText('Age'), { target: { value: '' } })
    fireEvent.change(within(dialog).getByLabelText('Pronouns'), { target: { value: 'Custom' } })
    fireEvent.change(within(dialog).getByLabelText('Subject'), { target: { value: 'xe' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/all three parts/)
    expect(actions.mutations.create).not.toHaveBeenCalled()
  })

  it('shows a NAME_TAKEN refusal under the name', async () => {
    const actions = makeActions({
      create: jest.fn(async () => {
        throw new DisguiseRequestError('taken', 409, 'NAME_TAKEN', { name: 'Count Orlov' })
      }),
    })
    const { onSaved } = renderEditor(null, actions)
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Count Orlov' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/A disguise called "Count Orlov" already hangs/)
    expect(within(dialog).getByLabelText('Name')).toHaveAttribute('aria-invalid', 'true')
    expect(onSaved).not.toHaveBeenCalled()
  })
})

describe('the outfit picker', () => {
  it("offers the shelf's own wardrobe and General's, live pieces only, and keeps a pick by id", async () => {
    const { actions } = renderEditor(null)
    const dialog = screen.getByRole('dialog')
    const picker = within(dialog).getByLabelText('Add a piece from the wardrobe')
    await waitFor(() => expect(within(picker).getByRole('option', { name: 'Monocle' })).toBeInTheDocument(), { timeout: 4000 })
    expect(within(picker).getByRole('option', { name: 'White tie and tails' })).toBeInTheDocument()
    expect(within(picker).queryByRole('option', { name: 'Moth-eaten cape' })).not.toBeInTheDocument()

    fireEvent.change(picker, { target: { value: 'w-monocle' } })
    expect(within(dialog).getByRole('button', { name: 'Remove Monocle from the outfit' })).toBeInTheDocument()

    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Count Orlov' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(actions.mutations.create).toHaveBeenCalledWith(PROJECT, expect.objectContaining({ outfit: ['w-monocle'] })),
    )
  })
})

describe('letters waiting', () => {
  it('lists the letters held for an existing disguise and discards one', async () => {
    renderEditor(ORLOV)
    const section = await screen.findByTestId('disguise-held-mail')
    await waitFor(() => expect(within(section).getByText(/2 letters are/)).toBeInTheDocument(), { timeout: 4000 })
    expect(within(section).getByText(/From Lady Agatha/)).toBeInTheDocument()

    fireEvent.click(within(section).getByRole('button', { name: 'Discard the letter from Jeeves' }))
    await waitFor(() => {
      const discard = requests.find((r) => r.url.includes('action=discard-held-mail'))
      expect(discard).toEqual({
        url: `/api/v1/projects/${PROJECT.id}/disguises/${ORLOV.id}?action=discard-held-mail`,
        method: 'POST',
        body: { ids: ['l2'] },
      })
    }, { timeout: 4000 })
  })

  it('shows no letters section for a new disguise', () => {
    renderEditor(null)
    expect(screen.queryByTestId('disguise-held-mail')).not.toBeInTheDocument()
  })
})
