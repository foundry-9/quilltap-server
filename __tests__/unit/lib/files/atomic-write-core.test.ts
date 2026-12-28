/**
 * The atomic-write core's folder flush (refactor-4-17-instance-core.md §6
 * Phase 11): off by default, so no existing caller changes; on, the folder is
 * opened and flushed after the rename; a folder that cannot be opened or
 * flushed (Windows) is logged at debug through the `log` handed in and never
 * fails the write, because by then the rename has happened. The rest of the
 * door's rules are held by atomic-write.test.ts, through the door.
 */

import fs from 'fs'
import os from 'os'
import path from 'path'
import {
  AtomicWriteOwnerError,
  writeFileAtomicCore,
  writeFileAtomicSyncCore,
  writeFileInPlaceSync,
} from '@/lib/files/atomic-write-core'

let dir = ''

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-atomic-write-core-'))
})

afterEach(() => {
  jest.restoreAllMocks()
  fs.rmSync(dir, { recursive: true, force: true })
})

const entries = (): string[] => fs.readdirSync(dir).sort()
const refused = () => Object.assign(new Error('EISDIR: illegal operation on a directory, open'), { code: 'EISDIR' })

describe('writeFileAtomicSyncCore', () => {
  it('does not touch the folder unless asked', () => {
    const open = jest.spyOn(fs, 'openSync')
    writeFileAtomicSyncCore(path.join(dir, 'a.json'), '{}')
    expect(open.mock.calls.filter(([p]) => String(p) === dir)).toEqual([])
  })

  it('opens and flushes the folder after the rename when asked', () => {
    const order: string[] = []
    const realOpen = fs.openSync
    const realRename = fs.renameSync
    jest.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      order.push('rename')
      return realRename(from, to)
    })
    jest.spyOn(fs, 'openSync').mockImplementation(((p: fs.PathLike, flags?: fs.OpenMode, mode?: fs.Mode | null) => {
      if (String(p) === dir) order.push('open folder')
      return realOpen(p, flags ?? 'r', mode)
    }) as typeof fs.openSync)
    const fsync = jest.spyOn(fs, 'fsyncSync')
    writeFileAtomicSyncCore(path.join(dir, 'a.json'), '{}', { syncDirectory: true })
    expect(order).toEqual(['rename', 'open folder'])
    expect(fsync).toHaveBeenCalledTimes(2)
    expect(entries()).toEqual(['a.json'])
  })

  it('logs and carries on when the folder cannot be opened', () => {
    const realOpen = fs.openSync
    jest.spyOn(fs, 'openSync').mockImplementation(((p: fs.PathLike, flags?: fs.OpenMode, mode?: fs.Mode | null) => {
      if (String(p) === dir) throw refused()
      return realOpen(p, flags ?? 'r', mode)
    }) as typeof fs.openSync)
    const log = { debug: jest.fn() }
    writeFileAtomicSyncCore(path.join(dir, 'a.json'), '{"b":1}', { syncDirectory: true, log })
    expect(fs.readFileSync(path.join(dir, 'a.json'), 'utf8')).toBe('{"b":1}')
    expect(log.debug).toHaveBeenCalledWith(
      'Could not flush the folder after an atomic write; the file itself is written',
      { module: 'files:atomic-write', folder: dir, error: 'EISDIR: illegal operation on a directory, open' },
    )
    expect(log.debug).toHaveBeenLastCalledWith('Atomic write', expect.objectContaining({ target: path.join(dir, 'a.json') }))
  })

  it('carries on when the folder cannot be flushed, with no log handed in', () => {
    const realFsync = fs.fsyncSync
    let calls = 0
    jest.spyOn(fs, 'fsyncSync').mockImplementation((fd) => {
      calls += 1
      if (calls === 2) throw Object.assign(new Error('EPERM: operation not permitted, fsync'), { code: 'EPERM' })
      return realFsync(fd)
    })
    expect(() => writeFileAtomicSyncCore(path.join(dir, 'a.json'), '{}', { syncDirectory: true })).not.toThrow()
    expect(entries()).toEqual(['a.json'])
  })
})

describe('writeFileAtomicCore', () => {
  it('does not touch the folder unless asked, and flushes it when asked', async () => {
    const open = jest.spyOn(fs.promises, 'open')
    await writeFileAtomicCore(path.join(dir, 'a.json'), '{}')
    expect(open.mock.calls.filter(([p]) => String(p) === dir)).toEqual([])
    await writeFileAtomicCore(path.join(dir, 'b.json'), '{}', { syncDirectory: true })
    expect(open.mock.calls.filter(([p]) => String(p) === dir).map(([, flags]) => flags)).toEqual(['r'])
  })

  it('logs and carries on when the folder cannot be opened', async () => {
    const realOpen = fs.promises.open
    jest.spyOn(fs.promises, 'open').mockImplementation(((p: fs.PathLike, flags?: string | number, mode?: fs.Mode) => {
      if (String(p) === dir) return Promise.reject(refused())
      return realOpen(p, flags, mode)
    }) as typeof fs.promises.open)
    const log = { debug: jest.fn() }
    await expect(writeFileAtomicCore(path.join(dir, 'a.json'), '{}', { syncDirectory: true, log })).resolves.toBeUndefined()
    expect(log.debug).toHaveBeenCalledWith(
      'Could not flush the folder after an atomic write; the file itself is written',
      expect.objectContaining({ folder: dir }),
    )
    expect(entries()).toEqual(['a.json'])
  })
})

describe('beforeRename', () => {
  it('runs once the temporary file is written, while the target still holds the old text', async () => {
    const target = path.join(dir, 'a.json')
    fs.writeFileSync(target, 'old')
    let seen: string[] = []
    await writeFileAtomicCore(target, 'new', {
      beforeRename: async () => {
        seen = entries().map((name) => fs.readFileSync(path.join(dir, name), 'utf-8'))
      },
    })
    expect(seen.sort()).toEqual(['new', 'old'])
    expect(fs.readFileSync(target, 'utf-8')).toBe('new')
  })

  it('stops the write when it throws: the target is untouched and nothing is left beside it', async () => {
    const target = path.join(dir, 'a.json')
    fs.writeFileSync(target, 'old')
    const stop = new Error('changed')
    await expect(writeFileAtomicCore(target, 'new', { beforeRename: async () => { throw stop } })).rejects.toBe(stop)
    expect(fs.readFileSync(target, 'utf-8')).toBe('old')
    expect(entries()).toEqual(['a.json'])
  })
})

describe('exactMode, owner and the in-place write (S3.P11 rework)', () => {
  const withUmask = (mask: number, fn: () => void): void => {
    const before = process.umask(mask)
    try {
      fn()
    } finally {
      process.umask(before)
    }
  }

  it('leaves the umask to narrow the mode by default, and sets it exactly with exactMode', () => {
    withUmask(0o277, () => {
      writeFileAtomicSyncCore(path.join(dir, 'a'), 'x', { mode: 0o600 })
      writeFileAtomicSyncCore(path.join(dir, 'b'), 'x', { mode: 0o600, exactMode: true })
    })
    expect(fs.statSync(path.join(dir, 'a')).mode & 0o777).toBe(0o400)
    expect(fs.statSync(path.join(dir, 'b')).mode & 0o777).toBe(0o600)
  })

  it('gives the temporary file the owner asked for before the rename', () => {
    const { uid, gid } = fs.statSync(dir)
    const fchown = jest.spyOn(fs, 'fchownSync')
    writeFileAtomicSyncCore(path.join(dir, 'a'), 'x', { owner: { uid, gid } })
    expect(fchown.mock.calls.map((c) => c.slice(1))).toEqual([[uid, gid]])
  })

  it('throws AtomicWriteOwnerError, renames nothing and removes the temporary file when the owner cannot be set', async () => {
    jest.spyOn(fs, 'fchownSync').mockImplementation(() => {
      throw Object.assign(new Error('EPERM: operation not permitted, fchown'), { code: 'EPERM' })
    })
    fs.writeFileSync(path.join(dir, 'a'), 'old')
    expect(() => writeFileAtomicSyncCore(path.join(dir, 'a'), 'new', { owner: { uid: 1, gid: 1 } })).toThrow(
      AtomicWriteOwnerError,
    )
    expect(fs.readFileSync(path.join(dir, 'a'), 'utf8')).toBe('old')
    expect(entries()).toEqual(['a'])

    const proto = Object.getPrototypeOf(await fs.promises.open(path.join(dir, 'a'), 'r').then(async (h) => {
      await h.close()
      return h
    }))
    jest.spyOn(proto, 'chown').mockRejectedValue(Object.assign(new Error('EPERM'), { code: 'EPERM' }))
    await expect(writeFileAtomicCore(path.join(dir, 'a'), 'new', { owner: { uid: 1, gid: 1 } })).rejects.toMatchObject({
      name: 'AtomicWriteOwnerError',
      code: 'EPERM',
    })
    expect(entries()).toEqual(['a'])
  })

  it('writeFileInPlaceSync overwrites the bytes, keeps the mode and flushes', () => {
    const target = path.join(dir, 'a')
    fs.writeFileSync(target, 'a longer old body', { mode: 0o640 })
    fs.chmodSync(target, 0o640)
    const fsync = jest.spyOn(fs, 'fsyncSync')
    writeFileInPlaceSync(target, 'new')
    expect(fs.readFileSync(target, 'utf8')).toBe('new')
    expect(fs.statSync(target).mode & 0o777).toBe(0o640)
    expect(fsync).toHaveBeenCalledTimes(1)
  })
})
