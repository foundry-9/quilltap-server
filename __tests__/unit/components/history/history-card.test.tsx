/**
 * The history card on a project's or a group's page: starting a history, and
 * the filings that want attention.
 */

import React from 'react'
import { screen, fireEvent, waitFor, within } from '@testing-library/react'
import { renderWithQuery } from '../../../helpers/renderWithQuery'
import { HistoryCard } from '@/components/history/HistoryCard'

function answerWith(handler: (url: string, init?: RequestInit) => unknown) {
  global.fetch = jest.fn().mockImplementation(async (url: string, init?: RequestInit) => ({
    ok: true,
    status: 200,
    statusText: '',
    json: async () => handler(String(url), init),
  })) as unknown as typeof fetch
}

const emptyView = {
  history: null,
  storeName: null,
  storeMountPointId: null,
  storeRefusal: null,
  sweepInFlight: false,
  filings: [],
  standingWords: 0,
  standingText: '',
  standingCapWords: 1000,
}

const keptView = {
  ...emptyView,
  history: {
    id: 'h1',
    ownerKind: 'project',
    ownerId: 'p1',
    sweepEnabled: true,
    sourceProjectIds: [],
    sweepFrom: '2026-12-01T00:00:00.000Z',
    lastSweptAt: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
  storeName: 'Harbour',
  filings: [{
    id: 'f1',
    historyId: 'h1',
    kind: 'entry',
    origin: 'sweep',
    mountPointId: 'mp1',
    path: 'Knowledge/History/2026-12-02.md',
    leads: ['The mill burned'],
    sources: [],
    itemCount: 1,
    facts: [],
    status: 'unreviewed',
    filedAt: '2026-12-02T00:00:00.000Z',
    createdAt: '2026-12-02T00:00:00.000Z',
    updatedAt: '2026-12-02T00:00:00.000Z',
    documentPresent: true,
  }],
}

describe('HistoryCard', () => {
  it('offers to keep a history when the owner keeps none, and starts one', async () => {
    const calls: Array<{ url: string; method: string; body?: string }> = []
    answerWith((url, init) => {
      calls.push({ url, method: init?.method ?? 'GET', body: init?.body as string | undefined })
      return init?.method === 'PUT' ? keptView : emptyView
    })
    renderWithQuery(<HistoryCard ownerKind="project" ownerId="p1" ownerName="Harbour" expanded onToggle={jest.fn()} />)
    const start = await screen.findByRole('button', { name: 'Keep a history' }, { timeout: 4000 })
    fireEvent.click(start)
    await waitFor(() => expect(calls.some(c => c.method === 'PUT' && c.url.includes('action=history'))).toBe(true), { timeout: 4000 })
    const put = calls.find(c => c.method === 'PUT')!
    expect(JSON.parse(put.body!)).toEqual({ start: true, sweepEnabled: true })
  })

  it('lists an unreviewed entry and marks it reviewed', async () => {
    const calls: Array<{ url: string; method: string; body?: string }> = []
    answerWith((url, init) => {
      calls.push({ url, method: init?.method ?? 'GET', body: init?.body as string | undefined })
      return init?.method === 'POST' ? { ok: true } : keptView
    })
    renderWithQuery(<HistoryCard ownerKind="project" ownerId="p1" ownerName="Harbour" expanded onToggle={jest.fn()} />)
    const lead = await screen.findByText('The mill burned', {}, { timeout: 4000 })
    const row = lead.closest('li') as HTMLElement
    fireEvent.click(within(row).getByRole('button', { name: 'Mark reviewed' }))
    await waitFor(() => expect(calls.some(c => c.method === 'POST' && c.url.includes('action=history-filing'))).toBe(true), { timeout: 4000 })
    const post = calls.find(c => c.method === 'POST')!
    expect(JSON.parse(post.body!)).toEqual({ filingId: 'f1', op: 'mark-reviewed' })
  })
})
