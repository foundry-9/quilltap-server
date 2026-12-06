/**
 * The recap prompt: each memory line carries its age and its date and time,
 * the archive rides along as settled facts to check against (not retell), and
 * the rules say a later change wins and nobody un-learns news — the stale
 * "Tobias does not know yet" that once outranked the telling.
 */

jest.mock('../../cheap-llm-tasks/core-execution', () => ({
  executeCheapLLMTask: jest.fn(),
}))

import { summarizeMemoryRecap } from '../recap-summary'
import { executeCheapLLMTask } from '../../cheap-llm-tasks/core-execution'
import type { CheapLLMSelection } from '@/lib/llm/cheap-llm'

const mockExecute = executeCheapLLMTask as jest.Mock
const selection = { provider: 'OPENAI', modelName: 'm', connectionProfileId: 'p', isLocal: false } as CheapLLMSelection

describe('summarizeMemoryRecap prompt', () => {
  beforeEach(() => {
    mockExecute.mockReset()
    mockExecute.mockResolvedValue({ success: true, result: 'ok' })
  })

  function sent(): { system: string; user: string } {
    const messages = mockExecute.mock.calls[0][1] as Array<{ role: string; content: string }>
    return { system: messages[0].content, user: messages[1].content }
  }

  it('dates each line and lists the settled facts after the memories', async () => {
    await summarizeMemoryRecap('Mara', {
      high: [{ summary: 'tobias does not know about the job offer', age: 'yesterday', when: '2026-12-04 22:48' }],
      medium: [],
      low: [{ summary: 'an undated line', age: 'last week', when: null }],
      settled: [{ summary: 'told tobias about the job offer at dinner', age: '3 days ago', when: '2026-12-03 11:43' }],
    }, selection, 'u')

    const { user } = sent()
    expect(user).toContain('- [yesterday · 2026-12-04 22:48] tobias does not know about the job offer')
    expect(user).toContain('- [last week] an undated line')
    const settledAt = user.indexOf('## Settled Facts')
    expect(settledAt).toBeGreaterThan(user.indexOf('## Memories'))
    expect(user.slice(settledAt)).toContain('- [3 days ago · 2026-12-03 11:43] told tobias about the job offer at dinner')
  })

  it('tells the model a later change wins, news is never un-learned, and settled facts are checked not retold', async () => {
    await summarizeMemoryRecap('Mara', { high: [{ summary: 'x', age: 'today' }], medium: [], low: [] }, selection, 'u')
    const { system, user } = sent()
    expect(system).toMatch(/People do not un-learn news/)
    expect(system).toMatch(/describe only how things stand now/)
    expect(system).toMatch(/Never contradict them\. Do not retell them/)
    expect(user).not.toContain('## Settled Facts')
  })

  it('does not call the model on settled facts alone', async () => {
    const result = await summarizeMemoryRecap('Mara', {
      high: [], medium: [], low: [],
      settled: [{ summary: 'a settled fact', age: 'today', when: '2026-12-05' }],
    }, selection, 'u')
    expect(result).toEqual({ success: true, result: '' })
    expect(mockExecute).not.toHaveBeenCalled()
  })
})
