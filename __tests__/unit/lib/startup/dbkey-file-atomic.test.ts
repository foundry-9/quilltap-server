/**
 * @jest-environment node
 *
 * The key file is written whole or not at all (#562, refactor-4-17-instance-core.md
 * §6 Phase 11).
 *
 * `writeDbKeyFile` and the legacy-flag rewrite inside `readDbKeyFile` go
 * through the atomic-write core: a temporary file beside the key file, created
 * 0600, flushed, renamed over it, and the folder flushed after. So at every
 * instant the key file is the whole old file or the whole new one. A write
 * that fails part-way (a full disk is simulated by a `writeFileSync` that
 * writes half its bytes and then throws) leaves the old file as it was.
 *
 * Also held here, from the coordinator's rulings on the row: a key file that
 * was 0644 is 0600 after a write; a symlinked key file is still a symlink
 * afterwards and its target holds the new content (a dangling link's target is
 * created, as before); a rename refused the Windows way (EPERM) rethrows and
 * leaves the old file whole; a failure to flush the folder never fails the
 * write; and a legacy file in a folder that cannot be written to still reads,
 * as it does today.
 *
 * Every file lives in a fresh temporary folder. The pepper and passphrase are
 * throwaway values made here; no assertion prints either (comparisons are
 * reduced to booleans so a failure shows no key material).
 */

import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import {
  DBKEY_FILENAME,
  type DbKeyFileData,
  readDbKeyFile,
  unwrapPepper,
  wrapPepper,
  writeDbKeyFile,
  writeDbKeyFileContent,
} from '@/lib/startup/dbkey-file'

const PASSPHRASE = crypto.randomBytes(12).toString('hex')
const PEPPER = crypto.randomBytes(32).toString('base64')
// One real wrapping for the whole file: PBKDF2 at 600k iterations is slow.
const ORIGINAL: DbKeyFileData = wrapPepper(PEPPER, PASSPHRASE)
/** A different file body that still holds the same wrapping. */
const UPDATED: DbKeyFileData = { ...ORIGINAL, minServerVersion: '99.0.0' }

const realWriteFileSync = fs.writeFileSync
const realOpenSync = fs.openSync

const isRoot = typeof process.getuid === 'function' && process.getuid() === 0

let dir = ''
let keyPath = ''
const extraDirs: string[] = []

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-dbkey-atomic-'))
  keyPath = path.join(dir, DBKEY_FILENAME)
})

afterEach(() => {
  jest.restoreAllMocks()
  for (const d of [dir, ...extraDirs.splice(0)]) {
    fs.chmodSync(d, 0o700)
    fs.rmSync(d, { recursive: true, force: true })
  }
})

const entries = (d: string = dir): string[] => fs.readdirSync(d).sort()
const bytesOf = (p: string): Buffer => fs.readFileSync(p)
const modeOf = (p: string): number => fs.statSync(p).mode & 0o777

/** The file still opens with the throwaway passphrase to the throwaway pepper. */
function opensToPepper(p: string): boolean {
  const data = readDbKeyFile(p)
  return data !== null && unwrapPepper(data, PASSPHRASE) === PEPPER
}

/** Simulate a full disk: every `writeFileSync` writes half its bytes, then throws. */
function failEveryWriteHalfway(): void {
  jest.spyOn(fs, 'writeFileSync').mockImplementation(((
    file: fs.PathOrFileDescriptor,
    data: string | NodeJS.ArrayBufferView,
    options?: fs.WriteFileOptions,
  ) => {
    const bytes = Buffer.from(typeof data === 'string' ? data : Buffer.from(data.buffer, data.byteOffset, data.byteLength))
    realWriteFileSync(file, bytes.subarray(0, Math.floor(bytes.length / 2)), options)
    throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })
  }) as typeof fs.writeFileSync)
}

describe('writeDbKeyFile is atomic (#562)', () => {
  it('leaves the old key file whole when the write fails part-way', () => {
    writeDbKeyFile(keyPath, ORIGINAL)
    const before = bytesOf(keyPath)

    failEveryWriteHalfway()
    const open = jest.spyOn(fs, 'openSync')
    expect(() => writeDbKeyFile(keyPath, UPDATED)).toThrow('ENOSPC')
    // A full disk never falls back to the in-place write (rework ruling 5).
    expect(open.mock.calls.filter(([p]) => String(p) === keyPath)).toEqual([])
    jest.restoreAllMocks()

    expect(bytesOf(keyPath).equals(before)).toBe(true)
    expect(opensToPepper(keyPath)).toBe(true)
    // The temporary file was removed; nothing but the key file is left.
    expect(entries()).toEqual([DBKEY_FILENAME])
  })

  it('writes exactly the bytes it wrote before: two-space JSON, no trailing newline', () => {
    writeDbKeyFile(keyPath, UPDATED)
    expect(bytesOf(keyPath).toString('utf8') === JSON.stringify(UPDATED, null, 2)).toBe(true)
    expect(entries()).toEqual([DBKEY_FILENAME])
  })

  it('stages under a dot-name in the same folder that is neither a key file nor a backup', () => {
    const rename = jest.spyOn(fs, 'renameSync')
    writeDbKeyFile(keyPath, ORIGINAL)
    const toKey = rename.mock.calls.filter(([, to]) => String(to) === keyPath)
    expect(toKey).toHaveLength(1)
    const temp = String(toKey[0][0])
    expect(path.dirname(temp)).toBe(dir)
    expect(path.basename(temp)).toMatch(/^\.quilltap\.dbkey\.[0-9a-f-]{36}\.qtwrite$/)
    expect(temp.endsWith('.dbkey')).toBe(false)
    expect(temp.includes('.bak-')).toBe(false)
  })

  it('creates a new key file 0600', () => {
    writeDbKeyFile(keyPath, ORIGINAL)
    expect(modeOf(keyPath)).toBe(0o600)
  })

  it('makes a key file that was 0644 into 0600 (the rename replaces it with the new file)', () => {
    writeDbKeyFile(keyPath, ORIGINAL)
    fs.chmodSync(keyPath, 0o644)
    writeDbKeyFile(keyPath, UPDATED)
    expect(modeOf(keyPath)).toBe(0o600)
  })

  it('creates a missing data folder, as before', () => {
    const nested = path.join(dir, 'data', DBKEY_FILENAME)
    writeDbKeyFile(nested, ORIGINAL)
    expect(opensToPepper(nested)).toBe(true)
    expect(entries(path.join(dir, 'data'))).toEqual([DBKEY_FILENAME])
  })

  it('rethrows a rename that fails with an I/O error, removes the temporary file and keeps the old file', () => {
    writeDbKeyFile(keyPath, ORIGINAL)
    const before = bytesOf(keyPath)
    jest.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw Object.assign(new Error('EIO: i/o error, rename'), { code: 'EIO' })
    })
    expect(() => writeDbKeyFile(keyPath, UPDATED)).toThrow('EIO')
    jest.restoreAllMocks()
    expect(bytesOf(keyPath).equals(before)).toBe(true)
    expect(entries()).toEqual([DBKEY_FILENAME])
  })

  it('flushes the folder after the rename', () => {
    const open = jest.spyOn(fs, 'openSync')
    const fsync = jest.spyOn(fs, 'fsyncSync')
    writeDbKeyFile(keyPath, ORIGINAL)
    const folderOpens = open.mock.calls.filter(([p]) => String(p) === dir)
    expect(folderOpens).toHaveLength(1)
    expect(folderOpens[0][1]).toBe('r')
    // The temporary file and the folder: two flushes.
    expect(fsync).toHaveBeenCalledTimes(2)
  })

  it('does not fail the write when the folder cannot be opened or flushed', () => {
    writeDbKeyFile(keyPath, ORIGINAL)
    jest.spyOn(fs, 'openSync').mockImplementation(((p: fs.PathLike, flags?: fs.OpenMode, mode?: fs.Mode | null) => {
      if (String(p) === dir) throw Object.assign(new Error('EISDIR: illegal operation on a directory, open'), { code: 'EISDIR' })
      return realOpenSync(p, flags ?? 'r', mode)
    }) as typeof fs.openSync)
    expect(() => writeDbKeyFile(keyPath, UPDATED)).not.toThrow()
    jest.restoreAllMocks()
    expect(bytesOf(keyPath).toString('utf8') === JSON.stringify(UPDATED, null, 2)).toBe(true)
    expect(entries()).toEqual([DBKEY_FILENAME])
  })
})

describe('a symlinked key file is written through, as before', () => {
  it('keeps the link and writes its target beside the target', () => {
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-dbkey-elsewhere-'))
    extraDirs.push(elsewhere)
    const target = path.join(elsewhere, 'kept-elsewhere.dbkey')
    writeDbKeyFile(target, ORIGINAL)
    // A relative link, so the resolution has to read it against the link's folder.
    const link = path.relative(dir, target)
    fs.symlinkSync(link, keyPath)

    const rename = jest.spyOn(fs, 'renameSync')
    writeDbKeyFile(keyPath, UPDATED)

    expect(fs.lstatSync(keyPath).isSymbolicLink()).toBe(true)
    expect(fs.readlinkSync(keyPath)).toBe(link)
    expect(bytesOf(target).toString('utf8') === JSON.stringify(UPDATED, null, 2)).toBe(true)
    expect(modeOf(target)).toBe(0o600)
    // The temporary file was in the target's folder and renamed over the
    // target (named by its real path: the link is read as the kernel reads it).
    const [from, to] = rename.mock.calls[rename.mock.calls.length - 1]
    expect(path.dirname(String(from))).toBe(fs.realpathSync(elsewhere))
    expect(String(to)).toBe(fs.realpathSync(target))
    expect(entries()).toEqual([DBKEY_FILENAME])
    expect(entries(elsewhere)).toEqual(['kept-elsewhere.dbkey'])
  })

  it('creates the target of a link that points at nothing yet', () => {
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-dbkey-elsewhere-'))
    extraDirs.push(elsewhere)
    const target = path.join(elsewhere, 'not-there-yet.dbkey')
    fs.symlinkSync(target, keyPath)

    writeDbKeyFile(keyPath, ORIGINAL)

    expect(fs.lstatSync(keyPath).isSymbolicLink()).toBe(true)
    expect(opensToPepper(target)).toBe(true)
    expect(modeOf(target)).toBe(0o600)
    expect(entries(elsewhere)).toEqual(['not-there-yet.dbkey'])
  })

  it('leaves a plain key file a plain file', () => {
    writeDbKeyFile(keyPath, ORIGINAL)
    writeDbKeyFile(keyPath, UPDATED)
    expect(fs.lstatSync(keyPath).isFile()).toBe(true)
  })
})

describe('the legacy-flag rewrite inside readDbKeyFile', () => {
  const LEGACY = (): string => JSON.stringify({ ...ORIGINAL, hasPassphrase: true }, null, 2)

  it('strips the flag and rewrites the file without it', () => {
    realWriteFileSync(keyPath, LEGACY(), { mode: 0o600 })
    const data = readDbKeyFile(keyPath)
    expect(data !== null && 'hasPassphrase' in data).toBe(false)
    expect('hasPassphrase' in JSON.parse(bytesOf(keyPath).toString('utf8'))).toBe(false)
    expect(opensToPepper(keyPath)).toBe(true)
    expect(entries()).toEqual([DBKEY_FILENAME])
  })

  it('leaves the file whole when the rewrite fails part-way, and the read still answers', () => {
    realWriteFileSync(keyPath, LEGACY(), { mode: 0o600 })
    const before = bytesOf(keyPath)

    failEveryWriteHalfway()
    const data = readDbKeyFile(keyPath)
    jest.restoreAllMocks()

    expect(data !== null && 'hasPassphrase' in data).toBe(false)
    expect(data !== null && unwrapPepper(data, PASSPHRASE) === PEPPER).toBe(true)
    expect(bytesOf(keyPath).equals(before)).toBe(true)
    expect(entries()).toEqual([DBKEY_FILENAME])
  })

  // Pinned on HEAD before the change: in a folder that cannot be written to,
  // a legacy key file still reads (the old in-place write needed only the
  // file to be writable). The atomic rewrite cannot create its temporary
  // file there; the read still answers with what it parsed.
  ;(isRoot ? it.skip : it)('still reads a legacy file in a folder that cannot be written to', () => {
    realWriteFileSync(keyPath, LEGACY(), { mode: 0o600 })
    fs.chmodSync(dir, 0o500)
    const data = readDbKeyFile(keyPath)
    fs.chmodSync(dir, 0o700)
    expect(data !== null && 'hasPassphrase' in data).toBe(false)
    expect(data !== null && unwrapPepper(data, PASSPHRASE) === PEPPER).toBe(true)
    expect(entries()).toEqual([DBKEY_FILENAME])
  })

  it('does not rename anything when there is no legacy flag', () => {
    writeDbKeyFile(keyPath, ORIGINAL)
    const rename = jest.spyOn(fs, 'renameSync')
    readDbKeyFile(keyPath)
    expect(rename).not.toHaveBeenCalled()
  })
})

// ─── Rework round (rulings 1–5, 9, 10), 2026-12-11 ───────────────────────────

const newLog = () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() })
const sysError = (code: string, call: string) => Object.assign(new Error(`${code}: refused, ${call}`), { code })
const isTemp = (p: unknown): boolean => /\.qtwrite$/.test(String(p))
const UPDATED_TEXT = JSON.stringify(UPDATED, null, 2)

describe('rework 1: a relative link is read against the real folder that holds it', () => {
  it('follows a link inside a symlinked folder as the kernel does', () => {
    // base/inst -> real/data, and real/data/quilltap.dbkey -> ../keys/k.
    // A write to base/inst/quilltap.dbkey must land in base/real/keys/k.
    fs.mkdirSync(path.join(dir, 'real', 'data'), { recursive: true })
    fs.mkdirSync(path.join(dir, 'real', 'keys'))
    const k = path.join(dir, 'real', 'keys', 'k')
    writeDbKeyFile(k, ORIGINAL)
    fs.symlinkSync(path.join('..', 'keys', 'k'), path.join(dir, 'real', 'data', DBKEY_FILENAME))
    fs.symlinkSync(path.join('real', 'data'), path.join(dir, 'inst'))

    writeDbKeyFile(path.join(dir, 'inst', DBKEY_FILENAME), UPDATED)

    expect(bytesOf(k).toString('utf8') === UPDATED_TEXT).toBe(true)
    expect(fs.lstatSync(path.join(dir, 'real', 'data', DBKEY_FILENAME)).isSymbolicLink()).toBe(true)
    expect(fs.existsSync(path.join(dir, 'keys'))).toBe(false)
    expect(entries(path.join(dir, 'real', 'keys'))).toEqual(['k'])
  })
})

describe('rework 2: a key file this process may not write is refused, not replaced', () => {
  ;(isRoot ? it.skip : it)('leaves a 0400 key file as it was and throws', () => {
    writeDbKeyFile(keyPath, ORIGINAL)
    fs.chmodSync(keyPath, 0o400)
    const before = bytesOf(keyPath)
    expect(() => writeDbKeyFile(keyPath, UPDATED)).toThrow(/EACCES/)
    expect(bytesOf(keyPath).equals(before)).toBe(true)
    expect(modeOf(keyPath)).toBe(0o400)
    expect(entries()).toEqual([DBKEY_FILENAME])
    fs.chmodSync(keyPath, 0o600)
  })
})

describe("rework 3: the file's owner is kept", () => {
  const posix = typeof process.geteuid === 'function'

  ;(posix ? it : it.skip)("gives the temporary file the target's owner when it differs from this process", () => {
    writeDbKeyFile(keyPath, ORIGINAL)
    const { uid, gid } = fs.statSync(keyPath)
    // Pretend to be someone else (the tests cannot be root): the target's
    // owner then differs, and the real fchown to the target's own ids succeeds.
    jest.spyOn(process, 'geteuid').mockReturnValue(uid + 1)
    const fchown = jest.spyOn(fs, 'fchownSync')
    writeDbKeyFile(keyPath, UPDATED)
    expect(fchown).toHaveBeenCalledTimes(1)
    expect(fchown.mock.calls[0].slice(1)).toEqual([uid, gid])
    expect(bytesOf(keyPath).toString('utf8') === UPDATED_TEXT).toBe(true)
  })

  it('does not chown when the owner matches, or when there is no key file yet', () => {
    const fchown = jest.spyOn(fs, 'fchownSync')
    writeDbKeyFile(keyPath, ORIGINAL)
    writeDbKeyFile(keyPath, UPDATED)
    expect(fchown).not.toHaveBeenCalled()
  })

  ;(posix ? it : it.skip)('writes in place, leaving no temporary file, when the chown fails', () => {
    writeDbKeyFile(keyPath, ORIGINAL)
    const { uid } = fs.statSync(keyPath)
    jest.spyOn(process, 'geteuid').mockReturnValue(uid + 1)
    jest.spyOn(fs, 'fchownSync').mockImplementation(() => {
      throw sysError('EPERM', 'fchown')
    })
    const rename = jest.spyOn(fs, 'renameSync')
    const log = newLog()
    writeDbKeyFileContent(keyPath, UPDATED_TEXT, log)
    expect(rename.mock.calls.filter(([, to]) => String(to) === keyPath)).toEqual([])
    expect(bytesOf(keyPath).toString('utf8') === UPDATED_TEXT).toBe(true)
    expect(log.warn).toHaveBeenCalledTimes(1)
    expect(entries()).toEqual([DBKEY_FILENAME])
  })
})

describe('rework 4: exactly 0600, whatever the umask', () => {
  it('makes a new key file 0600 under a umask that masks owner-write', () => {
    const before = process.umask(0o277)
    try {
      writeDbKeyFile(keyPath, ORIGINAL)
    } finally {
      process.umask(before)
    }
    expect(modeOf(keyPath)).toBe(0o600)
  })
})

describe('rework 5: where the safe write cannot be done, write in place and warn', () => {
  it('writes in place when the rename is refused as busy (a bind-mounted key file)', () => {
    writeDbKeyFile(keyPath, ORIGINAL)
    const realRename = fs.renameSync
    jest.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(to) === keyPath) throw sysError('EBUSY', 'rename')
      return realRename(from, to)
    })
    const log = newLog()
    writeDbKeyFileContent(keyPath, UPDATED_TEXT, log)
    expect(bytesOf(keyPath).toString('utf8') === UPDATED_TEXT).toBe(true)
    expect(log.warn).toHaveBeenCalledTimes(1)
    expect(log.warn.mock.calls[0][1]).toEqual({ path: keyPath, code: 'EBUSY' })
    expect(entries()).toEqual([DBKEY_FILENAME])
  })

  it('writes in place when the temporary file cannot be created (a folder it may not write)', () => {
    writeDbKeyFile(keyPath, ORIGINAL)
    jest.spyOn(fs, 'openSync').mockImplementation(((p: fs.PathLike, flags?: fs.OpenMode, mode?: fs.Mode | null) => {
      if (isTemp(p)) throw sysError('EACCES', 'open')
      return realOpenSync(p, flags ?? 'r', mode)
    }) as typeof fs.openSync)
    const log = newLog()
    writeDbKeyFileContent(keyPath, UPDATED_TEXT, log)
    expect(bytesOf(keyPath).toString('utf8') === UPDATED_TEXT).toBe(true)
    expect(log.warn).toHaveBeenCalledTimes(1)
    expect(log.warn.mock.calls[0][1]).toEqual({ path: keyPath, code: 'EACCES' })
    expect(entries()).toEqual([DBKEY_FILENAME])
  })

  it('keeps the mode of a key file written in place', () => {
    writeDbKeyFile(keyPath, ORIGINAL)
    fs.chmodSync(keyPath, 0o640)
    jest.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw sysError('EXDEV', 'rename')
    })
    writeDbKeyFileContent(keyPath, UPDATED_TEXT, newLog())
    expect(modeOf(keyPath)).toBe(0o640)
  })

  it('throws, with no in-place write, when there is no key file yet', () => {
    jest.spyOn(fs, 'openSync').mockImplementation(((p: fs.PathLike, flags?: fs.OpenMode, mode?: fs.Mode | null) => {
      if (isTemp(p)) throw sysError('EACCES', 'open')
      return realOpenSync(p, flags ?? 'r', mode)
    }) as typeof fs.openSync)
    const log = newLog()
    expect(() => writeDbKeyFileContent(keyPath, UPDATED_TEXT, log)).toThrow('EACCES')
    expect(log.warn).not.toHaveBeenCalled()
    expect(entries()).toEqual([])
  })

  it('throws, with no in-place write, on an error that does not mean "no rename here"', () => {
    writeDbKeyFile(keyPath, ORIGINAL)
    const before = bytesOf(keyPath)
    jest.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw sysError('EMFILE', 'rename')
    })
    const log = newLog()
    expect(() => writeDbKeyFileContent(keyPath, UPDATED_TEXT, log)).toThrow('EMFILE')
    expect(bytesOf(keyPath).equals(before)).toBe(true)
    expect(log.warn).not.toHaveBeenCalled()
  })

  it('throws the in-place write\'s own error when that fails too', () => {
    writeDbKeyFile(keyPath, ORIGINAL)
    jest.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw sysError('EBUSY', 'rename')
    })
    jest.spyOn(fs, 'openSync').mockImplementation(((p: fs.PathLike, flags?: fs.OpenMode, mode?: fs.Mode | null) => {
      if (String(p) === keyPath) throw sysError('EROFS', 'open')
      return realOpenSync(p, flags ?? 'r', mode)
    }) as typeof fs.openSync)
    expect(() => writeDbKeyFileContent(keyPath, UPDATED_TEXT, newLog())).toThrow('EROFS')
  })
})

describe('rework 9: writeDbKeyFile logs through the log it is given', () => {
  it('passes its log to the write: the path and the byte count, no content', () => {
    const log = newLog()
    writeDbKeyFile(keyPath, ORIGINAL, log)
    expect(log.debug).toHaveBeenCalledWith('Atomic write', {
      module: 'files:atomic-write',
      target: keyPath,
      bytes: Buffer.byteLength(JSON.stringify(ORIGINAL, null, 2)),
      fsync: true,
    })
  })
})

describe('rework 10: a read-only read leaves a legacy key file as it is', () => {
  it('drops the flag from what it returns and writes nothing', () => {
    const legacy = JSON.stringify({ ...ORIGINAL, hasPassphrase: false }, null, 2)
    realWriteFileSync(keyPath, legacy, { mode: 0o600 })
    const rename = jest.spyOn(fs, 'renameSync')
    const data = readDbKeyFile(keyPath, undefined, { readOnly: true })
    expect(data !== null && 'hasPassphrase' in data).toBe(false)
    expect(bytesOf(keyPath).toString('utf8') === legacy).toBe(true)
    expect(rename).not.toHaveBeenCalled()
  })
})
