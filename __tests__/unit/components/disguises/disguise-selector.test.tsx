/**
 * Tests for DisguiseSelector — "Arrives as", under Starting Outfit in New
 * Chat, Add Character and Merge From.
 *
 *  - A row is hidden for a character with no disguise within reach and none
 *    to arrive in as before; the block is hidden when every row is.
 *  - A row opens on the server's mode: "As themself", or "As before: P".
 *  - Choosing a disguise reports `chosen` with its file, and "The company
 *    knows who it is" adds `inOnIt: 'everyone'`; an untouched row is not sent.
 */

import { describe, it, expect, afterEach } from '@jest/globals'
import { screen, fireEvent, waitFor, within } from '@testing-library/react'
import React from 'react'
import { renderWithQuery } from '../../../helpers/renderWithQuery'
import { DisguiseSelector, arrivalClashes, arrivesAsBadge } from '@/components/disguises/disguise-selector'

const ADA = '11111111-1111-4111-8111-111111111111'
const BERT = '22222222-2222-4222-8222-222222222222'
const MOUNT = '55555555-5555-4555-8555-555555555555'

function disguise(name: string, overrides: Record<string, unknown> = {}) {
  return {
    id: `id-${name}`,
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
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    identity: null,
    description: null,
    physicalDescription: null,
    wearerNotes: null,
    folder: '',
    origin: { scope: 'general', id: null, name: 'Quilltap General' },
    mountPointId: MOUNT,
    path: `Disguises/${name}.md`,
    ...overrides,
  }
}

function routeFetch(pools: Record<string, unknown[]>) {
  const spy = jest.spyOn(global as unknown as { fetch: typeof fetch }, 'fetch')
  spy.mockClear()
  return spy.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input)
    const match = url.match(/\/api\/v1\/characters\/([^/]+)\/disguises\?action=reach/)
    const body = match ? { characterId: match[1], projectId: null, disguises: pools[match[1]] ?? [], unread: [] } : {}
    return Promise.resolve({ ok: true, status: 200, statusText: '', json: async () => body } as Response)
  })
}

afterEach(() => {
  jest.restoreAllMocks()
})

describe('arrivesAsBadge', () => {
  it('names how the seat arrives', () => {
    expect(arrivesAsBadge('none', null, null)).toBe('As themself')
    expect(arrivesAsBadge('chosen', 'Count Orlov', null)).toBe('As Count Orlov')
    expect(arrivesAsBadge('previous_chat', null, 'Miss Fenwick')).toBe('As before: Miss Fenwick')
  })
})

describe('arrivalClashes (#438)', () => {
  const ada = { id: 'c-ada', name: 'Ada' }
  const bob = { id: 'c-bob', name: 'Bob' }
  const stranger = { id: 'd-1', name: 'The Stranger', aliases: [] }

  it('flags the second row to choose a disguise another row already chose', () => {
    const clashes = arrivalClashes([{ character: ada, chosen: stranger }, { character: bob, chosen: stranger }])
    expect(clashes.has('c-ada')).toBe(false)
    expect(clashes.get('c-bob')).toMatch(/already chosen for Ada/)
  })

  it('flags a disguise answering to another arrival\'s name, aliases included', () => {
    const clashes = arrivalClashes([
      { character: ada, chosen: { id: 'd-2', name: 'Mr. Smith', aliases: ['bob'] } },
      { character: bob, chosen: null },
    ])
    expect(clashes.get('c-ada')).toMatch(/"Bob" already belongs/)
  })

  it('lets distinct disguises with distinct names through', () => {
    expect(arrivalClashes([{ character: ada, chosen: stranger }, { character: bob, chosen: { id: 'd-3', name: 'The Duke', aliases: [] } }]).size).toBe(0)
  })
})

describe('DisguiseSelector', () => {
  it('hides a row with nothing within reach and nothing to arrive in as before', async () => {
    const spy = routeFetch({ [ADA]: [disguise('Count Orlov')], [BERT]: [] })
    renderWithQuery(
      <DisguiseSelector
        characters={[{ id: ADA, name: 'Ada' }, { id: BERT, name: 'Bert' }]}
        onSelectionsChange={jest.fn()}
      />,
    )
    await screen.findByTestId(`disguise-selector-row-${ADA}`, {}, { timeout: 4000 })
    expect(screen.queryByTestId(`disguise-selector-row-${BERT}`)).toBeNull()
    expect(spy).toHaveBeenCalled()
  })

  it('renders nothing when no row has a disguise', async () => {
    const spy = routeFetch({ [BERT]: [] })
    renderWithQuery(<DisguiseSelector characters={[{ id: BERT, name: 'Bert' }]} onSelectionsChange={jest.fn()} />)
    await waitFor(() => expect(spy).toHaveBeenCalled(), { timeout: 4000 })
    expect(screen.queryByTestId('disguise-selector')).toBeNull()
  })

  it('opens on "As before" for a seat the server would carry over, and sends nothing untouched', async () => {
    routeFetch({ [BERT]: [] })
    const onChange = jest.fn()
    renderWithQuery(
      <DisguiseSelector
        characters={[{ id: BERT, name: 'Bert' }]}
        onSelectionsChange={onChange}
        defaultModes={{ [BERT]: 'previous_chat' }}
        previousDisguises={{ [BERT]: { name: 'Miss Fenwick', portraitUrl: null } }}
      />,
    )
    const row = await screen.findByTestId(`disguise-selector-row-${BERT}`, {}, { timeout: 4000 })
    expect(within(row).getByTestId('disguise-selector-badge').textContent).toBe('As before: Miss Fenwick')
    await waitFor(() => expect(onChange).toHaveBeenCalled(), { timeout: 4000 })
    expect(onChange).toHaveBeenLastCalledWith([])
  })

  it('reports a chosen disguise, and the company in on it', async () => {
    routeFetch({ [ADA]: [disguise('Count Orlov')] })
    const onChange = jest.fn()
    renderWithQuery(
      <DisguiseSelector characters={[{ id: ADA, name: 'Ada' }]} onSelectionsChange={onChange} />,
    )
    const row = await screen.findByTestId(`disguise-selector-row-${ADA}`, {}, { timeout: 4000 })
    expect(within(row).getByTestId('disguise-selector-badge').textContent).toBe('As themself')

    fireEvent.click(within(row).getByRole('button', { name: /Ada/ }))
    fireEvent.click(within(row).getByRole('radio', { name: /Count Orlov/ }))
    expect(within(row).getByTestId('disguise-selector-badge').textContent).toBe('As Count Orlov')
    expect(within(row).getByTestId('disguise-preview')).toBeTruthy()

    await waitFor(
      () => expect(onChange).toHaveBeenLastCalledWith([
        { characterId: ADA, mode: 'chosen', disguise: { mountPointId: MOUNT, path: 'Disguises/Count Orlov.md' } },
      ]),
      { timeout: 4000 },
    )

    fireEvent.click(within(row).getByLabelText('The company knows who it is'))
    await waitFor(
      () => expect(onChange).toHaveBeenLastCalledWith([
        { characterId: ADA, mode: 'chosen', disguise: { mountPointId: MOUNT, path: 'Disguises/Count Orlov.md' }, inOnIt: 'everyone' },
      ]),
      { timeout: 4000 },
    )

    fireEvent.click(within(row).getByRole('radio', { name: 'As themself' }))
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith([{ characterId: ADA, mode: 'none' }]), { timeout: 4000 })
  })
})
