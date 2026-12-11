/**
 * @jest-environment node
 *
 * The atomic-write door logs what it logged before its body moved into the
 * logger-free core (refactor-4-17-instance-core.md §6 Phase 11): the server's
 * logger, at debug, with the same message and the same fields, on a write
 * and on a failure, from both forms. The folder flush (off by default) adds
 * no line for a caller that does not ask for it.
 */

import fs from 'fs'
import os from 'os'
import path from 'path'
import { writeFileAtomic, writeFileAtomicSync } from '@/lib/files/atomic-write'
import { logger } from '@/lib/logger'

jest.mock('@/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() },
}))

let dir = ''

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-atomic-write-log-'))
  jest.mocked(logger.debug).mockClear()
})

afterEach(() => {
  jest.restoreAllMocks()
  fs.rmSync(dir, { recursive: true, force: true })
})

const TEMP = expect.stringMatching(/\/\.state\.json\.[0-9a-f-]{36}\.qtwrite$/)

describe.each([
  ['writeFileAtomic', (target: string, data: string, options?: { fsync?: boolean }) => writeFileAtomic(target, data, options)],
  ['writeFileAtomicSync', async (target: string, data: string, options?: { fsync?: boolean }) => writeFileAtomicSync(target, data, options)],
])('%s', (_name, write) => {
  it('logs one debug line on a write: target, bytes and fsync', async () => {
    const target = path.join(dir, 'state.json')
    await write(target, '{"a":"…"}', { fsync: false })
    expect(jest.mocked(logger.debug).mock.calls).toEqual([
      ['Atomic write', { module: 'files:atomic-write', target, bytes: 11, fsync: false }],
    ])
  })

  it('logs one debug line on a failure: target, temporary file and the error', async () => {
    const target = path.join(dir, 'state.json')
    fs.mkdirSync(target)
    fs.writeFileSync(path.join(target, 'inside'), 'x')
    await expect(write(target, '{}')).rejects.toThrow()
    expect(jest.mocked(logger.debug).mock.calls).toEqual([
      [
        'Atomic write failed; the target is untouched and the temporary file removed',
        { module: 'files:atomic-write', target, temp: TEMP, error: expect.any(String) },
      ],
    ])
  })
})
