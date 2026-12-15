/**
 * The close dialog: the draft arrives slice by slice, every item starts at
 * witnesses only, and confirming files exactly what the operator confirmed.
 */

import React from 'react'
import { screen, fireEvent, waitFor, act } from '@testing-library/react'
import { renderWithQuery } from '../../../helpers/renderWithQuery'
import { SceneCloseDialog } from '@/components/chat/scene-close/SceneCloseDialog'

const slice = (n: number, next: string | null, remaining: number) => ({
  title: n === 1 ? 'The fair' : '',
  items: [{
    lead: `Item ${n}`,
    text: `Text ${n}`,
    timePhrase: null,
    firstMessageId: `m${n}`,
    lastMessageId: `m${n}`,
    witnessCharacterIds: ['c1'],
    suggestedScopes: ['group:g1'],
    worldChange: null,
    worldChangeOn: false,
    fromEstablishedFact: false,
  }],
  nextAfterMessageId: next,
  slicesRemaining: remaining,
  stretchWitnessIds: ['c1'],
  characters: [{ id: 'c1', name: 'Ada' }],
  scopes: [{ key: 'group:g1', label: 'Group: Crew', scope: { kind: 'group', id: 'g1' }, hasHistory: true, refusal: null }],
  sweptLeads: [],
})

describe('SceneCloseDialog', () => {
  it('drafts every slice, then files the items at witnesses only', async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = []
    global.fetch = jest.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(init.body as string) : {}
      calls.push({ url: String(url), body })
      let answer: unknown = {}
      if (String(url).includes('scene-close-draft')) answer = body.afterMessageId ? slice(2, null, 0) : slice(1, 'm1', 1)
      else if (String(url).includes('action=scene-close')) answer = { memoryNote: null, entries: [], standingConflicts: [] }
      return { ok: true, status: 200, statusText: '', json: async () => answer }
    }) as unknown as typeof fetch

    const onClose = jest.fn()
    renderWithQuery(<SceneCloseDialog isOpen onClose={onClose} chatId="chat1" throughMessageId="m9" />)

    expect(await screen.findByDisplayValue('Item 2', {}, { timeout: 4000 })).toBeInTheDocument()
    expect(screen.getByDisplayValue('Item 1')).toBeInTheDocument()
    expect(screen.getByDisplayValue('The fair')).toBeInTheDocument()
    expect(screen.getAllByText(/\(suggested\)/).length).toBeGreaterThan(0)

    fireEvent.click(screen.getByRole('button', { name: 'Next: confirm' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Close the scene' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled(), { timeout: 4000 })

    const filed = calls.find(c => c.url.endsWith('action=scene-close'))!
    expect(filed.body.throughMessageId).toBe('m9')
    const items = filed.body.items as Array<{ lead: string; scopes: unknown[]; witnessCharacterIds: string[] }>
    expect(items.map(i => i.lead)).toEqual(['Item 1', 'Item 2'])
    expect(items.every(i => i.scopes.length === 0)).toBe(true)
    expect(items[0].witnessCharacterIds).toEqual(['c1'])
  })

  it('closing mid-draft stops the drafting; a reopened dialog gets none of the old run (H15)', async () => {
    const pending: Array<{ body: Record<string, unknown>; signal?: AbortSignal | null; resolve: (v: unknown) => void }> = []
    global.fetch = jest.fn().mockImplementation((_url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(init.body as string) : {}
      return new Promise((resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
        pending.push({ body, signal: init?.signal, resolve: (answer: unknown) => resolve({ ok: true, status: 200, statusText: '', json: async () => answer }) })
      })
    }) as unknown as typeof fetch

    const onClose = jest.fn()
    const { rerender } = renderWithQuery(<SceneCloseDialog isOpen onClose={onClose} chatId="chat1" throughMessageId="m9" />)
    await waitFor(() => expect(pending.length).toBe(1))

    // Close while slice 1 drafts: its request is aborted.
    rerender(<SceneCloseDialog isOpen={false} onClose={onClose} chatId="chat1" throughMessageId={null} />)
    expect(pending[0].signal?.aborted).toBe(true)
    // Even if its answer still lands, no further slice is asked for.
    await act(async () => { pending[0].resolve(slice(1, 'm1', 1)) })
    expect(pending.length).toBe(1)

    // Reopen on another message: a fresh run, and only its slices show.
    rerender(<SceneCloseDialog isOpen onClose={onClose} chatId="chat1" throughMessageId="m5" />)
    await waitFor(() => expect(pending.length).toBe(2))
    expect(pending[1].body).toMatchObject({ throughMessageId: 'm5', afterMessageId: null })
    expect(screen.queryByDisplayValue('Item 1')).not.toBeInTheDocument()
    // The new draft is still pending, so confirming stays off.
    expect(screen.getByRole('button', { name: 'Next: confirm' })).toBeDisabled()

    await act(async () => { pending[1].resolve(slice(3, null, 0)) })
    expect(await screen.findByDisplayValue('Item 3', {}, { timeout: 4000 })).toBeInTheDocument()
    expect(screen.queryByDisplayValue('Item 1')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Next: confirm' })).not.toBeDisabled()
  })
})
