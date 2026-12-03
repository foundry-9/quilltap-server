/**
 * @jest-environment node
 *
 * `findToolEnabledProfile`: the fallback profile of a tool-driven surface is
 * the default only if it allows tools, else the first profile that does.
 */

import { findToolEnabledProfile } from '../tool-profile'

const NO_TOOLS = { id: 'plain', userId: 'user-1', allowToolUse: false }
const WITH_TOOLS = { id: 'tools', userId: 'user-1', allowToolUse: true }

function makeRepos(defaultProfile: unknown, all: unknown[]) {
  return {
    connections: {
      findDefault: jest.fn().mockResolvedValue(defaultProfile),
      findByUserId: jest.fn().mockResolvedValue(all),
    },
  }
}

describe('findToolEnabledProfile', () => {
  it('returns the default profile when it allows tools, without listing the rest', async () => {
    const repos = makeRepos(WITH_TOOLS, [])
    expect((await findToolEnabledProfile(repos as never, 'user-1'))?.id).toBe('tools')
    expect(repos.connections.findByUserId).not.toHaveBeenCalled()
  })

  it('treats a profile that does not say as tool-enabled', async () => {
    const repos = makeRepos({ id: 'legacy', userId: 'user-1' }, [])
    expect((await findToolEnabledProfile(repos as never, 'user-1'))?.id).toBe('legacy')
  })

  it('passes over a no-tools default for the first profile that allows tools', async () => {
    const repos = makeRepos(NO_TOOLS, [NO_TOOLS, WITH_TOOLS])
    expect((await findToolEnabledProfile(repos as never, 'user-1'))?.id).toBe('tools')
  })

  it('looks past a missing default', async () => {
    const repos = makeRepos(null, [WITH_TOOLS])
    expect((await findToolEnabledProfile(repos as never, 'user-1'))?.id).toBe('tools')
  })

  it('returns null when no profile allows tools', async () => {
    const repos = makeRepos(NO_TOOLS, [NO_TOOLS])
    expect(await findToolEnabledProfile(repos as never, 'user-1')).toBeNull()
  })
})
