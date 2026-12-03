/**
 * Tests for useConnectionProfiles (`hooks/useConnectionProfiles.ts`) — the
 * connection profiles as display info.
 *
 *  - `toolsOnly` leaves out a profile with tool use switched off (Brahma and
 *    Calliope never run on one); without it every profile is listed.
 */

import { describe, it, expect, beforeEach } from '@jest/globals'
import { renderHook, waitFor } from '@testing-library/react'
import { createQueryWrapper } from '../../helpers/renderWithQuery'
import { useConnectionProfiles } from '@/hooks/useConnectionProfiles'

const mockFetch = global.fetch as jest.Mock

beforeEach(() => {
  mockFetch.mockImplementation(async (url: string) => ({
    ok: true,
    status: 200,
    json: async () =>
      url === '/api/v1/connection-profiles'
        ? {
            profiles: [
              { id: 'p1', name: 'Gatsby', provider: 'anthropic', modelName: 'm', allowToolUse: true },
              { id: 'p2', name: 'Daisy', provider: 'openai', modelName: 'm', allowToolUse: false },
              { id: 'p3', name: 'Nick', provider: 'openai', modelName: 'm' },
            ],
          }
        : {},
  }))
})

describe('useConnectionProfiles', () => {
  it('lists every profile by default', async () => {
    const { wrapper } = createQueryWrapper()
    const { result } = renderHook(() => useConnectionProfiles(), { wrapper })
    await waitFor(() => expect(result.current.profiles.map((p) => p.id)).toEqual(['p1', 'p2', 'p3']))
  })

  it('leaves out profiles with tool use switched off when toolsOnly', async () => {
    const { wrapper } = createQueryWrapper()
    const { result } = renderHook(() => useConnectionProfiles({ toolsOnly: true }), { wrapper })
    await waitFor(() => expect(result.current.profiles.map((p) => p.id)).toEqual(['p1', 'p3']))
  })
})
