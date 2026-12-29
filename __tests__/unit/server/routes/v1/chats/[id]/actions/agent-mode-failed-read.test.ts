/**
 * POST /api/v1/chats/[id]?action=toggle-agent-mode: what the answer needs is
 * read before the change, so a failed read of the settings never reports a
 * saved change as one that failed (refactor 5.1, S1.P15).
 */

jest.mock('@/lib/instance-settings', () => ({ getInstanceSettings: jest.fn() }))

import { getInstanceSettings } from '@/lib/instance-settings'
import { defaultInstanceSettings } from '@/lib/instance-settings/keys'
import { handleToggleAgentMode } from '@/server/routes/v1/chats/[id]/actions/agent-mode'
import { fakeRepositories } from '../../../../../../../helpers/fake-repositories'
import { readError } from '../../../../../../../helpers/sqlite-fault'

const CHAT = '11111111-1111-4111-8111-111111111111'
const press = (repos: ReturnType<typeof fakeRepositories>) => handleToggleAgentMode(
  new Request('http://localhost/', { method: 'POST', body: JSON.stringify({ enabled: true }) }), CHAT,
  { user: { id: 'user-1' }, repos: repos.container } as never,
)
const chatRepos = () => {
  let row: Record<string, unknown> = { id: CHAT, agentModeEnabled: null, participants: [], projectId: null }
  return fakeRepositories({
    chats: { findById: async () => row as never, update: async (_id, patch) => (row = { ...row, ...patch }) as never },
  })
}

it('saves nothing when the settings cannot be read', async () => {
  jest.mocked(getInstanceSettings).mockRejectedValue(readError('instance_settings'))
  const repos = chatRepos()
  await expect(press(repos)).rejects.toMatchObject({ code: 'READ_FAILED' })
  expect(repos.mocks.chats.update).not.toHaveBeenCalled()
})

it('answers the mode as it is after the change', async () => {
  jest.mocked(getInstanceSettings).mockResolvedValue(defaultInstanceSettings())
  const res = await press(chatRepos())
  expect(await res.json()).toMatchObject({ agentModeEnabled: true, resolvedAgentModeEnabled: true, agentModeSource: 'chat' })
})
