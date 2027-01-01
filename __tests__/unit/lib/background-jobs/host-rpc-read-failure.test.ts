/**
 * A read that failed in the parent is one in the job child too (refactor 5.1,
 * S1.P8). An error loses its class on the way over; as a plain one it stopped
 * the schedule tick at the first room that could not be read. The real client
 * and the real dispatcher; the channel between them is a structured clone.
 */

import { callHost, handleHostRpcResponse } from '@/lib/background-jobs/child/host-rpc-client'
import { dispatchHostRpcUnsafe } from '@/lib/background-jobs/host/host-rpc-dispatcher'
import { runWithJobClaim } from '@/lib/background-jobs/job-claim'
import { DatabaseUnavailableError, isReadFailure, isUnreadableError, RepositoryReadError } from '@/lib/database/repository-errors'
import { fileStorageManager } from '@/lib/file-storage/manager'

const cause = new Error('disk I/O error')
const realSend = process.send
beforeEach(() => {
  process.send = ((msg: never) => {
    void dispatchHostRpcUnsafe(msg).then((answer) => handleHostRpcResponse(structuredClone(answer)))
    return true
  }) as never
})
afterEach(() => { process.send = realSend })

it.each([
  ['a failed read', new RepositoryReadError('chats', 'Error finding entity by ID', { cause }), { failed: true, unreadable: true }],
  ['a database that is not open', new DatabaseUnavailableError('not connected', { cause }), { failed: true, unreadable: false }],
  ['any other failure', new Error('the vault exploded'), { failed: false, unreadable: false }],
])('%s', async (_what, thrown, told) => {
  jest.mocked(fileStorageManager.uploadFile).mockRejectedValueOnce(thrown)
  const error = await runWithJobClaim({ jobId: 'job-1', attempts: 1 } as never, () => callHost('uploadFile', {})).catch((e: unknown) => e as Error)
  expect({ failed: isReadFailure(error), unreadable: isUnreadableError(error) }).toEqual(told)
  expect(error).toMatchObject({ name: thrown.name, message: thrown.message })
})
