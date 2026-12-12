/**
 * @jest-environment node
 *
 * writeFileAtomic / writeFileAtomicSync: the target is whole or untouched.
 * Nothing is left beside the target after a success, the temporary file is
 * removed after a failure, a checksum mismatch refuses the rename, and the
 * temporary file is flushed to disk unless the caller opts out.
 *
 * Every write goes into a fresh directory under the OS temporary directory.
 */

import fs from 'fs'
import os from 'os'
import path from 'path'
import {
  AtomicWriteChecksumError,
  writeFileAtomic,
  writeFileAtomicSync,
} from '@/lib/files/atomic-write'
import { sha256OfString } from '@/lib/utils/sha256'

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})

let dir = ''

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-atomic-write-'))
})

afterEach(() => {
  jest.restoreAllMocks()
  fs.rmSync(dir, { recursive: true, force: true })
})

const entries = (): string[] => fs.readdirSync(dir).sort()

/** The FileHandle prototype, so its `sync` can be watched. */
async function fileHandlePrototype(): Promise<{ sync: () => Promise<void> }> {
  const probe = path.join(dir, 'probe')
  fs.writeFileSync(probe, '')
  const handle = await fs.promises.open(probe, 'r')
  await handle.close()
  fs.rmSync(probe)
  return Object.getPrototypeOf(handle)
}

describe('writeFileAtomic', () => {
  it('writes a new file and leaves nothing beside it', async () => {
    const target = path.join(dir, 'registry.json')
    await writeFileAtomic(target, '{"entries":[]}')
    expect(fs.readFileSync(target, 'utf8')).toBe('{"entries":[]}')
    expect(entries()).toEqual(['registry.json'])
  })

  it('replaces an existing file whole, from a string or from bytes', async () => {
    const target = path.join(dir, 'state.json')
    fs.writeFileSync(target, 'a much longer old body that must not survive as a tail')
    await writeFileAtomic(target, 'new')
    expect(fs.readFileSync(target, 'utf8')).toBe('new')
    await writeFileAtomic(target, new Uint8Array([0xe2, 0x80, 0xa6]))
    expect(fs.readFileSync(target, 'utf8')).toBe('…')
    expect(entries()).toEqual(['state.json'])
  })

  it('stages beside the target under a dot-name with a random part and the suffix', async () => {
    const target = path.join(dir, 'chapter.md')
    const rename = jest.spyOn(fs.promises, 'rename')
    await writeFileAtomic(target, 'text', { tempSuffix: '.quilltap-tmp' })
    await writeFileAtomic(target, 'text again', { tempSuffix: '.quilltap-tmp' })
    const temps = rename.mock.calls.map(([from]) => String(from))
    expect(temps).toHaveLength(2)
    for (const temp of temps) {
      expect(path.dirname(temp)).toBe(dir)
      expect(path.basename(temp)).toMatch(/^\.chapter\.md\.[0-9a-f-]{36}\.quilltap-tmp$/)
    }
    expect(temps[0]).not.toBe(temps[1])
    expect(path.basename(String(rename.mock.calls[0][1]))).toBe('chapter.md')
  })

  it('uses .qtwrite as the default suffix', async () => {
    const rename = jest.spyOn(fs.promises, 'rename')
    await writeFileAtomic(path.join(dir, 'a.json'), '{}')
    expect(String(rename.mock.calls[0][0])).toMatch(/\.qtwrite$/)
  })

  it('removes the temporary file and leaves the target when the rename fails', async () => {
    // A file cannot be renamed over a directory that holds something.
    const target = path.join(dir, 'busy')
    fs.mkdirSync(target)
    fs.writeFileSync(path.join(target, 'inside.txt'), 'keep')
    await expect(writeFileAtomic(target, 'bytes')).rejects.toThrow()
    expect(entries()).toEqual(['busy'])
    expect(fs.readFileSync(path.join(target, 'inside.txt'), 'utf8')).toBe('keep')
  })

  it('removes the temporary file when the rename reports an error', async () => {
    const target = path.join(dir, 'state.json')
    fs.writeFileSync(target, 'old')
    jest.spyOn(fs.promises, 'rename').mockRejectedValueOnce(Object.assign(new Error('disk full'), { code: 'ENOSPC' }))
    await expect(writeFileAtomic(target, 'new')).rejects.toThrow('disk full')
    expect(entries()).toEqual(['state.json'])
    expect(fs.readFileSync(target, 'utf8')).toBe('old')
  })

  it('refuses the rename on a checksum mismatch and leaves the target untouched', async () => {
    const target = path.join(dir, 'note.md')
    fs.writeFileSync(target, 'the old note')
    const wrong = sha256OfString('something else')
    const error = await writeFileAtomic(target, 'the new note', { expectSha256: wrong }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(AtomicWriteChecksumError)
    expect(error).toMatchObject({ target, expected: wrong, found: sha256OfString('the new note') })
    expect(fs.readFileSync(target, 'utf8')).toBe('the old note')
    expect(entries()).toEqual(['note.md'])
  })

  it('renames when the checksum matches', async () => {
    const target = path.join(dir, 'note.md')
    await writeFileAtomic(target, 'the new note', { expectSha256: sha256OfString('the new note') })
    expect(fs.readFileSync(target, 'utf8')).toBe('the new note')
    expect(entries()).toEqual(['note.md'])
  })

  it('fsyncs by default and not when told not to', async () => {
    const proto = await fileHandlePrototype()
    const sync = jest.spyOn(proto, 'sync')
    await writeFileAtomic(path.join(dir, 'a.json'), '{}')
    expect(sync).toHaveBeenCalledTimes(1)
    sync.mockClear()
    await writeFileAtomic(path.join(dir, 'b.json'), '{}', { fsync: false })
    expect(sync).not.toHaveBeenCalled()
  })

  it('creates the file with the mode asked for', async () => {
    const target = path.join(dir, 'secret.json')
    await writeFileAtomic(target, '{}', { mode: 0o600 })
    expect(fs.statSync(target).mode & 0o777).toBe(0o600)
  })

  it('rejects when the directory is missing, leaving nothing behind', async () => {
    await expect(writeFileAtomic(path.join(dir, 'missing', 'a.json'), '{}')).rejects.toMatchObject({ code: 'ENOENT' })
    expect(entries()).toEqual([])
  })
})

describe('writeFileAtomicSync', () => {
  it('writes and replaces whole, leaving nothing beside the target', () => {
    const target = path.join(dir, 'db-optimize-state.json')
    writeFileAtomicSync(target, 'first, and longer than the second')
    writeFileAtomicSync(target, 'second')
    expect(fs.readFileSync(target, 'utf8')).toBe('second')
    expect(entries()).toEqual(['db-optimize-state.json'])
  })

  it('removes the temporary file and leaves the target when the rename fails', () => {
    const target = path.join(dir, 'busy')
    fs.mkdirSync(target)
    fs.writeFileSync(path.join(target, 'inside.txt'), 'keep')
    expect(() => writeFileAtomicSync(target, 'bytes')).toThrow()
    expect(entries()).toEqual(['busy'])
  })

  it('refuses the rename on a checksum mismatch and leaves the target untouched', () => {
    const target = path.join(dir, 'note.md')
    fs.writeFileSync(target, 'the old note')
    expect(() => writeFileAtomicSync(target, 'the new note', { expectSha256: sha256OfString('other') })).toThrow(
      AtomicWriteChecksumError,
    )
    expect(fs.readFileSync(target, 'utf8')).toBe('the old note')
    expect(entries()).toEqual(['note.md'])
  })

  it('fsyncs by default and not when told not to', () => {
    const fsync = jest.spyOn(fs, 'fsyncSync')
    writeFileAtomicSync(path.join(dir, 'a.json'), '{}')
    expect(fsync).toHaveBeenCalledTimes(1)
    fsync.mockClear()
    writeFileAtomicSync(path.join(dir, 'b.json'), '{}', { fsync: false })
    expect(fsync).not.toHaveBeenCalled()
  })

  it('uses the suffix asked for', () => {
    const rename = jest.spyOn(fs, 'renameSync')
    writeFileAtomicSync(path.join(dir, 'a.json'), '{}', { tempSuffix: '.custom' })
    expect(path.basename(String(rename.mock.calls[0][0]))).toMatch(/^\.a\.json\.[0-9a-f-]{36}\.custom$/)
  })
})
