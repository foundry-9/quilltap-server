/**
 * A host call has no limit, since some are long by nature, so a long wait is
 * told of (refactor 5.1, S13.P10): one warning after a minute, with the method
 * and the job, and another when the answer comes. The real client; the test
 * plays the parent.
 */

const mockWarn = jest.fn()
jest.mock('@/lib/logger', () => {
  const logger = { debug: jest.fn(), info: jest.fn(), error: jest.fn(), warn: (...args: unknown[]) => mockWarn(...args), child: () => logger }
  return { logger }
})

import { callHost, handleHostRpcResponse } from '@/lib/background-jobs/child/host-rpc-client'
import { runWithJobClaim } from '@/lib/background-jobs/job-claim'
import type { ChildHostRpcRequestMessage, ParentHostRpcResponseMessage } from '@/lib/background-jobs/ipc-types'

const realSend = process.send
let sent: ChildHostRpcRequestMessage[]

beforeEach(() => {
  jest.useFakeTimers()
  mockWarn.mockClear()
  sent = []
  process.send = ((msg: ChildHostRpcRequestMessage) => { sent.push(msg); return true }) as never
})
afterEach(() => {
  process.send = realSend
  jest.useRealTimers()
})

const call = (method: ChildHostRpcRequestMessage['method'], jobId = 'job-1') =>
  runWithJobClaim({ jobId, attempts: 2 }, () => callHost(method, {}))

const answer = (index: number, rest: Partial<ParentHostRpcResponseMessage>) =>
  handleHostRpcResponse({ type: 'host-rpc-response', requestId: sent[index].requestId, ok: true, ...rest } as ParentHostRpcResponseMessage)

it('warns once after a minute, goes on waiting, and warns again when the answer comes', async () => {
  const waiting = call('reapplyEmbeddingProfile')

  jest.advanceTimersByTime(59_999)
  expect(mockWarn).not.toHaveBeenCalled()
  jest.advanceTimersByTime(1)
  const named = { method: 'reapplyEmbeddingProfile', requestId: sent[0].requestId, jobId: 'job-1', attempts: 2 }
  expect(mockWarn.mock.calls).toEqual([['Host RPC has no answer yet; still waiting', { ...named, waitedMs: 60_000 }]])

  jest.advanceTimersByTime(600_000)
  expect(mockWarn).toHaveBeenCalledTimes(1)

  answer(0, { result: { rewritten: 7 } })
  await expect(waiting).resolves.toEqual({ rewritten: 7 })
  expect(mockWarn.mock.calls.slice(1)).toEqual([['Host RPC was answered after a long wait', { ...named, waitedMs: 660_000, ok: true }]])
})

it('tells of a late failure as it does of a late answer', async () => {
  const waiting = call('uploadFile')
  const failed = expect(waiting).rejects.toThrow('the vault exploded')
  jest.advanceTimersByTime(61_000)
  answer(0, { ok: false, error: { message: 'the vault exploded' } })
  await failed
  expect(mockWarn).toHaveBeenLastCalledWith('Host RPC was answered after a long wait', expect.objectContaining({ method: 'uploadFile', waitedMs: 61_000, ok: false }))
})

it('says nothing of a call answered within the minute, then or later', async () => {
  const waiting = call('admitMemory')
  jest.advanceTimersByTime(59_000)
  answer(0, { result: 'kept' })
  await expect(waiting).resolves.toBe('kept')
  expect(jest.getTimerCount()).toBe(0)
  expect(mockWarn).not.toHaveBeenCalled()
})

it('warns only of the call that waits, when two are out at once', async () => {
  const slow = call('uploadFile', 'job-slow')
  const quick = call('admitMemory', 'job-quick')
  answer(1, { result: 'kept' })
  await quick
  jest.advanceTimersByTime(60_000)
  expect(mockWarn.mock.calls.map(([, told]) => told.jobId)).toEqual(['job-slow'])
  answer(0, {})
  await slow
})

it('leaves no clock running for a call that could not be sent', async () => {
  process.send = (() => { throw new Error('channel closed') }) as never
  await expect(call('uploadFile')).rejects.toThrow('channel closed')
  expect(jest.getTimerCount()).toBe(0)
})
