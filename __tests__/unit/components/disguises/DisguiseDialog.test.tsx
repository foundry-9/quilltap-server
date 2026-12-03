/**
 * Tests for DisguiseDialog — "A Change of Face", the Salon's door to a seat's
 * disguise.
 *
 *  - The reachable disguises are listed by shelf; choosing one previews it.
 *  - Put It On sends the file, the announcement, who is in on it and "Dress
 *    the part".
 *  - A refusal for a name already in the room is shown in words.
 *  - A seat in disguise shows what it wears and its earlier wearings; Take It
 *    Off sends "Change back".
 *  - Nothing may change while an autonomous run is running.
 *  - A name a character elsewhere answers to is warned of as an impostor.
 */

import { describe, it, expect, afterEach } from '@jest/globals'
import { screen, fireEvent, waitFor, within } from '@testing-library/react'
import React from 'react'
import { renderWithQuery } from '../../../helpers/renderWithQuery'
import { DisguiseDialog } from '@/components/disguises/DisguiseDialog'

jest.mock('@/lib/toast', () => ({
  showErrorToast: jest.fn(),
  showSuccessToast: jest.fn(),
  showInfoToast: jest.fn(),
  showWarningToast: jest.fn(),
}))

const CHAT = '11111111-1111-4111-8111-111111111111'
const WEARER = '22222222-2222-4222-8222-222222222222'
const OTHER = '33333333-3333-4333-8333-333333333333'
const ORLOV = '44444444-4444-4444-8444-444444444444'
const MOUNT = '55555555-5555-4555-8555-555555555555'
const OLD_MASK = '66666666-6666-4666-8666-666666666666'

const seat = { participantId: 'seat-w', characterId: WEARER, name: 'Wilhelmina' }
const otherSeat = { participantId: 'seat-k', characterId: OTHER, name: 'Kit' }

function disguise(overrides: Record<string, unknown> = {}) {
  return {
    id: ORLOV,
    name: 'Count Orlov',
    aliases: ['The Count'],
    pronouns: { subject: 'he', object: 'him', possessive: 'his' },
    age: 52,
    physicalPrompts: {},
    humanoid: true,
    outfit: ['Opera cloak'],
    imageFileId: null,
    metadata: {},
    archivedAt: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    identity: 'A Russian nobleman of uncertain fortune.',
    description: 'Charming, and a little too interested in the silver.',
    physicalDescription: 'Tall, grey-whiskered.',
    wearerNotes: null,
    folder: '',
    origin: { scope: 'character', id: WEARER, name: 'Wilhelmina' },
    mountPointId: MOUNT,
    path: 'Disguises/Count Orlov.md',
    ...overrides,
  }
}

function snapshot(id: string, name: string) {
  return {
    disguiseId: id,
    name,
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
    portraitImageId: null,
    source: null,
    takenAt: '2026-12-01T10:00:00.000Z',
  }
}

function row(entryIndex: number, kind: 'on' | 'off', at: string, id: string | null, name: string | null, extra: Record<string, unknown> = {}) {
  return {
    id: `row-${entryIndex}`,
    chatId: CHAT,
    participantId: seat.participantId,
    characterId: WEARER,
    entryIndex,
    effectiveAt: at,
    kind,
    disguiseId: id,
    disguiseName: name,
    snapshot: id && name ? snapshot(id, name) : null,
    announcement: 'swap',
    knownTo: [],
    outfitEntryBefore: null,
    sourceMountPointId: null,
    sourcePath: null,
    hostMessageId: null,
    source: 'operator',
    createdAt: at,
    ...extra,
  }
}

interface RouteOpts {
  rows?: unknown[]
  disguises?: unknown[]
  characters?: Array<{ id: string; name: string; aliases?: string[] }>
  disguiseResponse?: { status: number; body: unknown }
}

function routeFetch(opts: RouteOpts = {}) {
  const spy = jest.spyOn(global as unknown as { fetch: typeof fetch }, 'fetch')
  // The global fetch is jest-fetch-mock's: its calls outlive a restore.
  spy.mockClear()
  return spy.mockImplementation((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as Request).url
      const reply = (body: unknown, status = 200) =>
        Promise.resolve({ ok: status < 400, status, statusText: '', json: async () => body } as Response)
      if (url.includes('action=disguise-ledger')) return reply({ data: { rows: opts.rows ?? [], portraitUrls: {} } })
      if (url.includes('action=disguise')) {
        const r = opts.disguiseResponse ?? { status: 200, body: { data: { row: {}, hostMessageId: null, impostorOf: [], outfitSkipped: [], mailReleased: 0 } } }
        return reply(r.body, r.status)
      }
      if (url.includes('action=reach')) return reply({ characterId: WEARER, projectId: null, disguises: opts.disguises ?? [], unread: [] })
      if (url.includes('action=held-mail')) return reply({ letters: [] })
      if (url.startsWith('/api/v1/characters')) return reply({ characters: opts.characters ?? [] })
      return reply({})
    })
}

function disguiseCalls(spy: ReturnType<typeof routeFetch>) {
  return spy.mock.calls
    .filter(([input]) => String(input).includes('action=disguise') && !String(input).includes('disguise-ledger'))
    .map(([, init]) => JSON.parse(String((init as RequestInit).body)))
}

function renderDialog(props: Partial<React.ComponentProps<typeof DisguiseDialog>> = {}) {
  return renderWithQuery(
    <DisguiseDialog onClose={jest.fn()} chatId={CHAT} seat={seat} otherSeats={[otherSeat]} {...props} />,
  )
}

afterEach(() => {
  jest.restoreAllMocks()
})

describe('DisguiseDialog', () => {
  it('lists the disguises within reach by shelf, previews one, and puts it on', async () => {
    const spy = routeFetch({ disguises: [disguise()] })
    renderDialog()
    const dialog = await screen.findByTestId('disguise-dialog')

    const shelf = await within(dialog).findByRole('group', { name: 'Wilhelmina' }, { timeout: 4000 })
    fireEvent.click(within(shelf).getByRole('button', { name: /Count Orlov/ }))

    const preview = within(dialog).getByTestId('disguise-preview')
    expect(within(preview).getByText('Also known as The Count')).toBeTruthy()
    expect(within(preview).getByText('he/him/his · age 52')).toBeTruthy()
    expect(within(preview).getByText('Opera cloak')).toBeTruthy()

    fireEvent.click(within(dialog).getByLabelText('Kit'))
    expect(within(dialog).getByLabelText('Dress the part')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Put It On' }))

    await waitFor(() => expect(disguiseCalls(spy)).toHaveLength(1), { timeout: 4000 })
    expect(disguiseCalls(spy)[0]).toEqual({
      participantId: 'seat-w',
      op: 'put-on',
      disguise: { mountPointId: MOUNT, path: 'Disguises/Count Orlov.md' },
      announce: 'swap',
      knownTo: ['seat-k'],
      dress: true,
    })
  })

  it('hides "Who is in on it?" for a reveal and sends no audience', async () => {
    const spy = routeFetch({ disguises: [disguise({ outfit: [] })] })
    renderDialog()
    const dialog = await screen.findByTestId('disguise-dialog')
    fireEvent.click(await within(dialog).findByRole('button', { name: /Count Orlov/ }, { timeout: 4000 }))

    fireEvent.click(within(dialog).getByRole('radio', { name: 'Before their very eyes' }))
    expect(within(dialog).queryByText('Who is in on it?')).toBeNull()
    expect(within(dialog).queryByLabelText('Dress the part')).toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Put It On' }))

    await waitFor(() => expect(disguiseCalls(spy)).toHaveLength(1), { timeout: 4000 })
    expect(disguiseCalls(spy)[0]).toEqual({
      participantId: 'seat-w',
      op: 'put-on',
      disguise: { mountPointId: MOUNT, path: 'Disguises/Count Orlov.md' },
      announce: 'reveal',
    })
  })

  it('words a refusal for a name already in the room', async () => {
    routeFetch({
      disguises: [disguise()],
      disguiseResponse: {
        status: 409,
        body: { error: '"Count Orlov" already belongs to someone in the room.', code: 'NAME_IN_ROOM', details: { name: 'Count Orlov' } },
      },
    })
    renderDialog()
    const dialog = await screen.findByTestId('disguise-dialog')
    fireEvent.click(await within(dialog).findByRole('button', { name: /Count Orlov/ }, { timeout: 4000 }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Put It On' }))

    const alert = await within(dialog).findByRole('alert', {}, { timeout: 4000 })
    expect(alert.textContent).toContain('Count Orlov already answers to someone in the room')
  })

  it('shows what the seat wears now and before, and takes it off with "Change back"', async () => {
    const spy = routeFetch({
      disguises: [disguise()],
      rows: [
        row(0, 'on', '2026-12-01T09:00:00.000Z', OLD_MASK, 'Miss Fenwick'),
        row(1, 'off', '2026-12-01T09:30:00.000Z', null, null),
        row(2, 'on', '2026-12-01T10:00:00.000Z', ORLOV, 'Count Orlov', { outfitEntryBefore: 3, knownTo: ['seat-k'] }),
      ],
    })
    renderDialog()
    const dialog = await screen.findByTestId('disguise-dialog')

    await within(dialog).findByText('Wilhelmina, presently going about as Count Orlov', {}, { timeout: 4000 })
    expect(within(dialog).getByLabelText('Earlier disguises in this chat').textContent).toContain('Miss Fenwick')
    // Kit is already in on it: ticked and fixed.
    const kit = within(dialog).getByLabelText(/^Kit/) as HTMLInputElement
    expect(kit.checked).toBe(true)
    expect(kit.disabled).toBe(true)

    const changeBack = within(dialog).getByLabelText('Change back (when taking it off)') as HTMLInputElement
    expect(changeBack.checked).toBe(true)
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Not a word' }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Take It Off' }))

    await waitFor(() => expect(disguiseCalls(spy)).toHaveLength(1), { timeout: 4000 })
    expect(disguiseCalls(spy)[0]).toEqual({ participantId: 'seat-w', op: 'take-off', announce: 'none', changeBack: true })
  })

  it('keeps everyone already in on it when changing to another face, unless unticked', async () => {
    const FENWICK = '77777777-7777-4777-8777-777777777777'
    const third = { participantId: 'seat-m', characterId: '88888888-8888-4888-8888-888888888888', name: 'Mabel' }
    const spy = routeFetch({
      disguises: [disguise(), disguise({ id: FENWICK, name: 'Miss Fenwick', aliases: [], outfit: [], path: 'Disguises/Miss Fenwick.md' })],
      rows: [row(0, 'on', '2026-12-01T10:00:00.000Z', ORLOV, 'Count Orlov', { knownTo: ['seat-k', 'seat-m'] })],
    })
    renderDialog({ otherSeats: [otherSeat, third] })
    const dialog = await screen.findByTestId('disguise-dialog')
    await within(dialog).findByText('Wilhelmina, presently going about as Count Orlov', {}, { timeout: 4000 })
    fireEvent.click(await within(dialog).findByRole('button', { name: /Miss Fenwick/ }, { timeout: 4000 }))

    // For a change the boxes describe the new face: ticked, and free to untick.
    const kit = within(dialog).getByLabelText(/^Kit/) as HTMLInputElement
    const mabel = within(dialog).getByLabelText(/^Mabel/) as HTMLInputElement
    expect(kit.checked).toBe(true)
    expect(kit.disabled).toBe(false)
    fireEvent.click(mabel)
    expect(mabel.checked).toBe(false)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Change' }))

    await waitFor(() => expect(disguiseCalls(spy)).toHaveLength(1), { timeout: 4000 })
    expect(disguiseCalls(spy)[0]).toEqual({
      participantId: 'seat-w',
      op: 'change',
      disguise: { mountPointId: MOUNT, path: 'Disguises/Miss Fenwick.md' },
      announce: 'swap',
      knownTo: ['seat-k'],
    })
  })

  it('disables every change, with the reason, while an autonomous run is running', async () => {
    routeFetch({ disguises: [disguise()] })
    renderDialog({ blockedReason: 'The autonomous room is running. Pause it before anyone changes their face.' })
    const dialog = await screen.findByTestId('disguise-dialog')
    expect(within(dialog).getByText(/Pause it before anyone changes their face/)).toBeTruthy()
    fireEvent.click(await within(dialog).findByRole('button', { name: /Count Orlov/ }, { timeout: 4000 }))
    expect((within(dialog).getByRole('button', { name: 'Put It On' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('warns of an impostor when a character elsewhere answers to the name', async () => {
    routeFetch({ disguises: [disguise()], characters: [{ id: 'elsewhere', name: 'The Count' }] })
    renderDialog()
    const dialog = await screen.findByTestId('disguise-dialog')
    fireEvent.click(await within(dialog).findByRole('button', { name: /Count Orlov/ }, { timeout: 4000 }))
    await within(dialog).findByText(/An impostor! The Count goes by this name elsewhere/, {}, { timeout: 4000 })
  })
})
