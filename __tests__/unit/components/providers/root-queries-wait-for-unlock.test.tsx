/**
 * #649 — on a new or locked instance, the queries mounted at the app root (the
 * session and the instance settings) fetched before setup or unlock had
 * happened. Their routes answer 503 ("Setup required") and 423 ("Locked"), and
 * the client asked again and again, filling the console on every first boot.
 * They now wait until `GET /api/v1/system/unlock` reports the instance ready.
 *
 * Renders the real root `Providers` (theme, inspector, realtime socket and the
 * two `matchMedia` readers stubbed out) with `fetch` routed by URL.
 */

import React from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import { Providers, useSession } from '@/components/providers/session-provider'
import { INSTANCE_READY_POLL_MS } from '@/lib/hooks/use-instance-ready'

// jest.setup.ts stubs the session provider for every suite; this one is about it.
jest.unmock('@/components/providers/session-provider')
jest.mock('@/components/providers/realtime-provider', () => ({ RealtimeProvider: () => null }))
jest.mock('@/components/providers/theme-provider', () => ({
  ThemeProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))
jest.mock('@/components/theme-inspect/InspectProvider', () => ({
  InspectProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))
// These two read `matchMedia`, which jsdom lacks; neither fetches.
jest.mock('@/components/providers/content-width-provider', () => ({
  ContentWidthProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))
jest.mock('@/components/providers/touch-return-provider', () => ({
  TouchReturnProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))

type UnlockState = 'resolved' | 'needs-setup' | 'needs-passphrase' | 'needs-vault-storage'

let unlockState: UnlockState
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

/** What the server answers: the gated routes refuse until the key is in hand. */
function route(input: RequestInfo | URL): Response {
  const url = String(input)
  if (url.startsWith('/api/v1/system/unlock')) {
    return json({ state: unlockState, hasUserPassphrase: false, autoLockMinutes: null })
  }
  if (unlockState === 'needs-setup') return json({ error: 'Setup required', pepperState: 'needs-setup' }, 503)
  if (unlockState === 'needs-passphrase') return json({ error: 'Locked', pepperState: 'needs-passphrase' }, 423)
  if (url.startsWith('/api/v1/session')) return json({ user: { id: 'u1', email: 'u@example.test' }, expires: '2099-01-01' })
  if (url.startsWith('/api/v1/settings/chat')) return json({ avatarDisplayStyle: 'CIRCULAR' })
  if (url.startsWith('/api/v1/tags')) return json({ tags: [] })
  return json({})
}

function calledUrls(): string[] {
  return fetchMock.mock.calls.map(([input]) => String(input))
}

function gatedCalls(): string[] {
  return calledUrls().filter((u) => !u.startsWith('/api/v1/system/unlock'))
}

function unlockCalls(): number {
  return calledUrls().filter((u) => u.startsWith('/api/v1/system/unlock')).length
}

function SessionProbe() {
  return <p>session: {useSession().status}</p>
}

function renderRoot() {
  return render(
    <Providers>
      <SessionProbe />
    </Providers>,
  )
}

describe('root queries wait for the instance to be ready (#649)', () => {
  beforeEach(() => {
    fetchMock.mockReset()
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => route(input))
  })

  it.each<[UnlockState, number]>([
    ['needs-setup', 503],
    ['needs-passphrase', 423],
  ])('asks nothing gated while the state is %s (which answers %i)', async (state) => {
    unlockState = state
    renderRoot()

    // Two reads of the unlock state: the first, and one poll after it.
    await waitFor(() => expect(unlockCalls()).toBeGreaterThanOrEqual(2), { timeout: INSTANCE_READY_POLL_MS + 2000 })

    expect(gatedCalls()).toEqual([])
    expect(screen.getByText('session: loading')).toBeTruthy()
  })

  it('fetches the session and instance settings once the instance is resolved', async () => {
    unlockState = 'needs-setup'
    renderRoot()
    await waitFor(() => expect(unlockCalls()).toBe(1), { timeout: 4000 })
    expect(gatedCalls()).toEqual([])

    // Setup finishes; the next poll sees it.
    await act(async () => {
      unlockState = 'resolved'
    })
    await waitFor(
      () => {
        expect(gatedCalls()).toEqual(
          expect.arrayContaining(['/api/v1/session', '/api/v1/settings/chat']),
        )
      },
      { timeout: INSTANCE_READY_POLL_MS + 2000 },
    )
    await waitFor(() => expect(screen.getByText('session: authenticated')).toBeTruthy(), { timeout: 4000 })
    // Nothing gated was answered with a refusal along the way.
    for (const result of fetchMock.mock.results) {
      const res = (await result.value) as Response
      expect([423, 503]).not.toContain(res.status)
    }
  })

  it('treats a key from the environment with no key file yet as ready', async () => {
    unlockState = 'needs-vault-storage'
    renderRoot()
    await waitFor(
      () => expect(gatedCalls()).toEqual(expect.arrayContaining(['/api/v1/session', '/api/v1/settings/chat'])),
      { timeout: 4000 },
    )
  })
})
