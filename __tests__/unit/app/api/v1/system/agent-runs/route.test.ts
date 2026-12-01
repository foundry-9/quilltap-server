/**
 * @jest-environment node
 *
 * GET /api/v1/system/agent-runs: the tool loops with no stream of their own
 * that are under way in one scope, read from the in-memory registry.
 */

import { NextRequest } from 'next/server'
import { GET } from '@/app/api/v1/system/agent-runs/route'
import { openAgentRun, __resetAgentRunsForTests } from '@/lib/agent-runs/registry'
import { WORKBENCH_AGENT_RUN_SCOPE } from '@/lib/agent-runs/types'
import { encodeFrame } from '@/lib/chat/stream-frames'

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})
jest.mock('@/lib/api/middleware', () => ({
  createContextHandler:
    (handler: (req: unknown, ctx: unknown) => Promise<unknown>) =>
    async (req: unknown, ctx: unknown) =>
      handler(req, ctx),
}))
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }))

const get = (query: string) =>
  GET(new NextRequest(`http://localhost:3000/api/v1/system/agent-runs${query}`), {} as never)

afterEach(() => __resetAgentRunsForTests())

describe('GET /api/v1/system/agent-runs', () => {
  it('answers with the runs under way in the scope asked for, and only those', async () => {
    const run = openAgentRun({ scope: 'chat-1', kind: 'brahma', actor: 'Brahma' })
    encodeFrame(run.encoder, { kind: 'toolsDetected', names: ['run_sql'], arguments: [{ sql: 'select 1' }] })
    run.reasoning('Counting the tables.')
    openAgentRun({ scope: 'chat-2', kind: 'carina', actor: 'Friday' })

    const res = await get('?scope=chat-1')

    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    const body = await res.json()
    expect(body.runs).toHaveLength(1)
    expect(body.runs[0]).toMatchObject({
      id: run.id,
      scope: 'chat-1',
      kind: 'brahma',
      actor: 'Brahma',
      reasoning: 'Counting the tables.',
      toolCalls: [{ name: 'run_sql', arguments: { sql: 'select 1' }, pending: true }],
    })
  })

  it('reads the Workbench as a scope of its own', async () => {
    openAgentRun({ scope: WORKBENCH_AGENT_RUN_SCOPE, kind: 'custom-tool-research', actor: 'Pascal', subject: 'Archive' })

    const body = await (await get(`?scope=${WORKBENCH_AGENT_RUN_SCOPE}`)).json()

    expect(body.runs.map((r: { subject: string }) => r.subject)).toEqual(['Archive'])
  })

  it('answers with an empty list when nothing is running', async () => {
    const res = await get('?scope=chat-1')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ runs: [] })
  })

  it('refuses a request that names no scope', async () => {
    expect((await get('')).status).toBe(400)
    expect((await get('?scope=%20')).status).toBe(400)
  })
})
