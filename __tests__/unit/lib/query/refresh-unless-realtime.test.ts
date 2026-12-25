/** After a write, the lists are read again by hand only when the realtime socket will not say so. */

import type { QueryClient } from '@tanstack/query-core'
import { refreshUnlessRealtime } from '@/lib/query/refresh-unless-realtime'
import { getRealtimeStatus } from '@/lib/realtime/client'

jest.mock('@/lib/realtime/client', () => ({ getRealtimeStatus: jest.fn() }))

const status = getRealtimeStatus as jest.Mock
const invalidateQueries = jest.fn(async () => {})
const client = { invalidateQueries } as unknown as QueryClient

beforeEach(() => invalidateQueries.mockClear())

it('leaves it to a connected socket', async () => {
  status.mockReturnValue('connected')
  await refreshUnlessRealtime(client, [['atlas']])
  expect(invalidateQueries).not.toHaveBeenCalled()
})

it.each(['connecting', 'disconnected'])('refreshes every list while the socket is %s', async (state) => {
  status.mockReturnValue(state)
  await refreshUnlessRealtime(client, [['atlas'], ['chats', 'c-1']])
  expect(invalidateQueries.mock.calls).toEqual([[{ queryKey: ['atlas'] }], [{ queryKey: ['chats', 'c-1'] }]])
})
