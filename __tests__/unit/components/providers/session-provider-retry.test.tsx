/**
 * #683 — a thrown `/api/v1/session` fetch (the server restarting, a network
 * blip) marked the user unauthenticated and was not retried for five minutes:
 * the app drew the rail-less shell, and a failed refetch mid-session dropped
 * the whole workspace. A thrown fetch now takes the 5xx path (status
 * "loading", the 5-second retry), and a live session survives a failed
 * refetch.
 *
 * Renders the real root `Providers` with the instance reported ready and
 * `fetch` scripted per call.
 */

import React from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { Providers, useSession } from '@/components/providers/session-provider'

// jest.setup.ts stubs the session provider for every suite; this one is about it.
jest.unmock('@/components/providers/session-provider')
jest.mock('@/lib/hooks/use-instance-ready', () => ({ useInstanceReady: () => true }))
jest.mock('@/components/providers/realtime-provider', () => ({ RealtimeProvider: () => null }))
jest.mock('@/components/providers/theme-provider', () => ({
  ThemeProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))
jest.mock('@/components/theme-inspect/InspectProvider', () => ({
  InspectProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))
// These two read `matchMedia`, which jsdom lacks; neither fetches the session.
jest.mock('@/components/providers/content-width-provider', () => ({
  ContentWidthProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))
jest.mock('@/components/providers/touch-return-provider', () => ({
  TouchReturnProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))

const fetchMock = global.fetch as jest.Mock

function json(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: '',
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response
}

const SESSION = { user: { id: 'u1', email: 'u@example.test' }, expires: '2099-01-01', instanceId: 'scope-1' }

/** What the session route does on each call, in order; the last repeats. */
let sessionAnswers: Array<'throw' | Response>

function route(input: RequestInfo | URL): Promise<Response> {
  const url = String(input)
  if (url.startsWith('/api/v1/session')) {
    const next = sessionAnswers.length > 1 ? sessionAnswers.shift()! : sessionAnswers[0]
    if (next === 'throw') return Promise.reject(new TypeError('Failed to fetch'))
    return Promise.resolve(next)
  }
  if (url.startsWith('/api/v1/settings/chat')) return Promise.resolve(json({ avatarDisplayStyle: 'CIRCULAR' }))
  if (url.startsWith('/api/v1/tags')) return Promise.resolve(json({ tags: [] }))
  return Promise.resolve(json({}))
}

function sessionCalls(): number {
  return fetchMock.mock.calls.filter(([input]) => String(input).startsWith('/api/v1/session')).length
}

function SessionProbe() {
  const { status, update } = useSession()
  return (
    <>
      <p>session: {status}</p>
      <button type="button" onClick={() => void update()}>Refetch</button>
    </>
  )
}

/** A refetch, as the five-minute interval would make it. */
async function refetch() {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Refetch' }))
  })
  await flush()
}

async function flush() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

describe('session fetch failures retry quickly and keep a live session (#683)', () => {
  let errorSpy: jest.SpyInstance
  let debugSpy: jest.SpyInstance

  beforeEach(() => {
    jest.useFakeTimers()
    fetchMock.mockReset()
    fetchMock.mockImplementation(route)
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
    debugSpy = jest.spyOn(console, 'debug').mockImplementation(() => {})
  })

  afterEach(() => {
    jest.useRealTimers()
    errorSpy.mockRestore()
    debugSpy.mockRestore()
  })

  it('stays loading after a thrown first fetch and retries within seconds', async () => {
    sessionAnswers = ['throw', json(SESSION)]
    render(<Providers><SessionProbe /></Providers>)
    await flush()

    expect(sessionCalls()).toBe(1)
    expect(screen.getByText('session: loading')).toBeTruthy()

    await act(async () => {
      jest.advanceTimersByTime(5000)
    })
    await flush()

    expect(sessionCalls()).toBe(2)
    expect(screen.getByText('session: authenticated')).toBeTruthy()
  })

  it('keeps an authenticated session when a refetch throws, then recovers on the fast retry', async () => {
    sessionAnswers = [json(SESSION), 'throw', json(SESSION)]
    render(<Providers><SessionProbe /></Providers>)
    await flush()
    expect(screen.getByText('session: authenticated')).toBeTruthy()

    await refetch()
    expect(sessionCalls()).toBe(2)
    expect(screen.getByText('session: authenticated')).toBeTruthy()

    await act(async () => {
      jest.advanceTimersByTime(5000)
    })
    await flush()
    expect(sessionCalls()).toBe(3)
    expect(screen.getByText('session: authenticated')).toBeTruthy()

    // Healthy again: the fast retry stops.
    await act(async () => {
      jest.advanceTimersByTime(15000)
    })
    expect(sessionCalls()).toBe(3)
  })

  it('keeps an authenticated session on a refused (4xx) refetch, without the fast retry', async () => {
    sessionAnswers = [json(SESSION), json({ error: 'Forbidden' }, 403)]
    render(<Providers><SessionProbe /></Providers>)
    await flush()
    expect(screen.getByText('session: authenticated')).toBeTruthy()

    await refetch()
    expect(screen.getByText('session: authenticated')).toBeTruthy()

    await act(async () => {
      jest.advanceTimersByTime(15000)
    })
    expect(sessionCalls()).toBe(2)
  })
})
