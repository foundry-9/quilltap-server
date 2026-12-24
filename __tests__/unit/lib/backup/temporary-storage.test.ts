/**
 * The archives that wait on disk between requests: a backup until it is
 * downloaded, an upload until it is restored. Real files in the system's
 * temporary folder.
 */

import fs from 'fs'
import os from 'os'
import path from 'path'

import {
  consumeRestoreUpload,
  discardTemporaryArchives,
  findRestoreUpload,
  receiveRestoreUpload,
  retrieveTemporaryBackup,
  storeTemporaryBackup,
} from '@/lib/backup/temporary-storage'
import { allowRunsAfterUnlock, runStoppable, stopRunsForLock, untilRunStopped } from '@/lib/process/stoppable-runs'

const body = (...chunks: string[]) => new ReadableStream<Uint8Array>({
  start(controller) {
    for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk))
    controller.close()
  },
})
const uploadsOnDisk = () => fs.readdirSync(os.tmpdir()).filter((name) => /^quilltap-restore-.*\.zip$/.test(name))

function backupOnDisk(): string {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'quilltap-backup-'))
  const zip = path.join(folder, 'quilltap-backup-now.zip')
  fs.writeFileSync(zip, 'zip')
  return zip
}

afterEach(async () => {
  jest.useRealTimers()
  allowRunsAfterUnlock()
  await discardTemporaryArchives()
})

it('writes an upload whole, for its owner only', async () => {
  const { uploadId, size } = await receiveRestoreUpload(body('one ', 'two'))
  const file = findRestoreUpload(uploadId)!
  expect(size).toBe(7)
  expect(fs.readFileSync(file, 'utf8')).toBe('one two')
  expect(fs.statSync(file).mode & 0o777).toBe(0o600)
})

it('deletes everything waiting at a lock, folder included', async () => {
  const { uploadId } = await receiveRestoreUpload(body('data'))
  const upload = findRestoreUpload(uploadId)!
  const zip = backupOnDisk()
  storeTemporaryBackup('b1', zip, 'u1')

  await discardTemporaryArchives()

  expect(fs.existsSync(upload)).toBe(false)
  expect(fs.existsSync(path.dirname(zip))).toBe(false)
  expect(retrieveTemporaryBackup('b1')).toBeNull()
  expect(findRestoreUpload(uploadId)).toBeNull()
})

it('leaves alone a backup somebody is already downloading', async () => {
  const zip = backupOnDisk()
  storeTemporaryBackup('b1', zip, 'u1')
  expect(retrieveTemporaryBackup('b1')?.zipPath).toBe(zip)
  await discardTemporaryArchives()
  expect(fs.existsSync(zip)).toBe(true)
  fs.rmSync(path.dirname(zip), { recursive: true })
})

it('leaves nothing of an upload that a lock fell in', async () => {
  const before = uploadsOnDisk()
  const endless = new ReadableStream<Uint8Array>({
    start: (controller) => controller.enqueue(new TextEncoder().encode('half of it')),
  })
  const receiving = expect(runStoppable('request', () => receiveRestoreUpload(endless))).rejects.toThrow('locked')
  while (uploadsOnDisk().length === before.length) await new Promise((resolve) => setImmediate(resolve))
  await stopRunsForLock()
  await receiving
  expect(uploadsOnDisk()).toEqual(before)
})

it('keeps an upload whose restore failed for another try, and deletes it once one succeeds (#854)', async () => {
  const { uploadId } = await receiveRestoreUpload(body('data'))
  const file = findRestoreUpload(uploadId)!
  await expect(consumeRestoreUpload(uploadId, async () => {
    // Off the list while it is in use: neither the sweep nor a second restore may have it.
    expect(findRestoreUpload(uploadId)).toBeNull()
    throw new Error('bad zip')
  })).rejects.toThrow('bad zip')
  expect(findRestoreUpload(uploadId)).toBe(file)
  await expect(consumeRestoreUpload(uploadId, async (zip) => fs.readFileSync(zip, 'utf8'))).resolves.toEqual({ result: 'data' })
  expect(fs.existsSync(file)).toBe(false)
  await expect(consumeRestoreUpload(uploadId, async () => 'again')).resolves.toBeNull()
})

it('sweeps an upload kept after a failed restore, an hour later', async () => {
  jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] })
  const { uploadId } = await receiveRestoreUpload(body('data'))
  const file = findRestoreUpload(uploadId)!
  await expect(consumeRestoreUpload(uploadId, async () => { throw new Error('bad zip') })).rejects.toThrow('bad zip')
  jest.advanceTimersByTime(62 * 60_000)
  while (fs.existsSync(file)) await new Promise((resolve) => setImmediate(resolve))
  expect(findRestoreUpload(uploadId)).toBeNull()
}, 5_000)

it('deletes an upload whose restore a lock stopped', async () => {
  const { uploadId } = await receiveRestoreUpload(body('data'))
  const file = findRestoreUpload(uploadId)!
  const restoring = expect(
    runStoppable('restore', () => consumeRestoreUpload(uploadId, () => untilRunStopped(() => new Promise(() => undefined)))),
  ).rejects.toThrow('locked')
  await stopRunsForLock()
  await restoring
  expect(fs.existsSync(file)).toBe(false)
  expect(findRestoreUpload(uploadId)).toBeNull()
})

it('sweeps an expired upload with nobody asking', async () => {
  jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] })
  const { uploadId } = await receiveRestoreUpload(body('data'))
  const file = findRestoreUpload(uploadId)!
  jest.advanceTimersByTime(59 * 60_000)
  expect(findRestoreUpload(uploadId)).toBe(file)
  jest.advanceTimersByTime(3 * 60_000)
  while (fs.existsSync(file)) await new Promise((resolve) => setImmediate(resolve))
  expect(findRestoreUpload(uploadId)).toBeNull()
}, 5_000)
