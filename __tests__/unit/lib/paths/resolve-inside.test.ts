/**
 * `resolveInside` is the one containment check for caller-supplied relative
 * paths: absolute and NUL-bearing paths are refused, `..` may not climb out,
 * a sibling directory sharing the base's prefix is outside, and with
 * `realpath` a symlink inside the base cannot lead out of it — whether or not
 * the final file exists yet.
 */

jest.mock('@/lib/logger', () => {
  const mock = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() }
  mock.child.mockReturnValue(mock)
  return { logger: mock }
})

import fs from 'fs'
import os from 'os'
import path from 'path'
import {
  PathOutsideBaseError,
  isInside,
  locateEntry,
  realpathDeepest,
  realpathDeepestSync,
  resolveInside,
  resolveInsideDetailed,
  resolveInsideSync,
} from '@/lib/paths/resolve-inside'

let root: string
let base: string
let outside: string

beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'resolve-inside-')))
  base = path.join(root, 'theme')
  outside = path.join(root, 'theme-other')
  fs.mkdirSync(path.join(base, 'fonts'), { recursive: true })
  fs.mkdirSync(outside, { recursive: true })
  fs.writeFileSync(path.join(base, 'fonts', 'a.woff2'), 'x')
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret')
  // A directory link and a file link that both leave the base.
  fs.symlinkSync(outside, path.join(base, 'escape-dir'))
  fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(base, 'escape-file'))
  // A dangling link whose (missing) target is outside the base.
  fs.symlinkSync(path.join(outside, 'not-yet.txt'), path.join(base, 'dangling-out'))
  // A link that stays inside the base.
  fs.symlinkSync(path.join(base, 'fonts'), path.join(base, 'fonts-alias'))
})

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

function reasonOf(fn: () => unknown): string | undefined {
  try {
    fn()
  } catch (err) {
    return err instanceof PathOutsideBaseError ? err.reason : `other:${(err as Error).message}`
  }
  return undefined
}

async function asyncReasonOf(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p
  } catch (err) {
    return err instanceof PathOutsideBaseError ? err.reason : `other:${(err as NodeJS.ErrnoException).code}`
  }
  return undefined
}

describe('isInside', () => {
  it('is separator-aware', () => {
    expect(isInside('/a/theme', '/a/theme/x')).toBe(true)
    expect(isInside('/a/theme', '/a/theme-evil/x')).toBe(false)
    expect(isInside('/a/theme', '/a/theme')).toBe(true)
    expect(isInside('/a/theme', '/a/theme', false)).toBe(false)
    expect(isInside('/a/theme', '/a/theme/..foo')).toBe(true)
    expect(isInside('/a/theme', '/a')).toBe(false)
  })
})

describe('resolveInside (lexical)', () => {
  it('resolves an ordinary relative path', async () => {
    await expect(resolveInside(base, 'fonts/a.woff2')).resolves.toBe(path.join(base, 'fonts', 'a.woff2'))
    expect(resolveInsideSync(base, './fonts/../fonts/a.woff2')).toBe(path.join(base, 'fonts', 'a.woff2'))
  })

  it('refuses traversal out of the base', () => {
    expect(reasonOf(() => resolveInsideSync(base, '../theme-other/secret.txt'))).toBe('outside-base')
    expect(reasonOf(() => resolveInsideSync(base, 'fonts/../../etc/passwd'))).toBe('outside-base')
    expect(reasonOf(() => resolveInsideSync(base, '..'))).toBe('outside-base')
  })

  it('refuses a sibling directory that shares the base prefix', () => {
    expect(reasonOf(() => resolveInsideSync(base, '../theme-other'))).toBe('outside-base')
  })

  it('refuses absolute paths rather than re-rooting them', () => {
    expect(reasonOf(() => resolveInsideSync(base, '/etc/passwd'))).toBe('absolute')
    expect(reasonOf(() => resolveInsideSync(base, path.join(base, 'fonts')))).toBe('absolute')
  })

  it('refuses NUL bytes and non-strings', () => {
    expect(reasonOf(() => resolveInsideSync(base, 'fonts/a\0.woff2'))).toBe('nul-byte')
    expect(reasonOf(() => resolveInsideSync(base, undefined as unknown as string))).toBe('invalid')
  })

  it('treats the base itself as inside unless allowBase is false', () => {
    expect(resolveInsideSync(base, '')).toBe(base)
    expect(reasonOf(() => resolveInsideSync(base, '.', { allowBase: false }))).toBe('outside-base')
  })

  it('does not follow symlinks without the realpath option', () => {
    expect(resolveInsideSync(base, 'escape-file')).toBe(path.join(base, 'escape-file'))
  })
})

describe('resolveInside (realpath)', () => {
  it('refuses a symlinked directory that leads out, even for a missing leaf', async () => {
    expect(await asyncReasonOf(resolveInside(base, 'escape-dir/secret.txt', { realpath: true }))).toBe('outside-base')
    expect(await asyncReasonOf(resolveInside(base, 'escape-dir/new/deeper.txt', { realpath: true }))).toBe('outside-base')
    expect(reasonOf(() => resolveInsideSync(base, 'escape-dir/new.txt', { realpath: true }))).toBe('outside-base')
  })

  it('refuses a symlinked file that leads out', async () => {
    expect(await asyncReasonOf(resolveInside(base, 'escape-file', { realpath: true }))).toBe('outside-base')
    expect(reasonOf(() => resolveInsideSync(base, 'escape-file', { realpath: true }))).toBe('outside-base')
  })

  it('refuses a dangling symlink whose target is outside', async () => {
    expect(await asyncReasonOf(resolveInside(base, 'dangling-out', { realpath: true }))).toBe('outside-base')
    expect(reasonOf(() => resolveInsideSync(base, 'dangling-out', { realpath: true }))).toBe('outside-base')
  })

  it('accepts a link that stays inside and a leaf that does not exist yet', async () => {
    const detailed = await resolveInsideDetailed(base, 'fonts-alias/a.woff2', { realpath: true })
    expect(detailed.absolutePath).toBe(path.join(base, 'fonts-alias', 'a.woff2'))
    expect(detailed.realPath).toBe(path.join(base, 'fonts', 'a.woff2'))
    await expect(resolveInside(base, 'fonts/new/b.woff2', { realpath: true })).resolves.toBe(
      path.join(base, 'fonts', 'new', 'b.woff2')
    )
  })

  it('compares against the real base when the base itself is reached through a link', async () => {
    const linkedBase = path.join(root, 'linked-theme')
    fs.symlinkSync(base, linkedBase)
    await expect(resolveInside(linkedBase, 'fonts/a.woff2', { realpath: true })).resolves.toBe(
      path.join(linkedBase, 'fonts', 'a.woff2')
    )
    expect(await asyncReasonOf(resolveInside(linkedBase, 'escape-file', { realpath: true }))).toBe('outside-base')
  })
})

describe('a broken link is followed as the disk follows it', () => {
  let shelf: string
  let annex: string

  beforeEach(() => {
    const yard = fs.mkdtempSync(path.join(root, 'yard-'))
    shelf = path.join(yard, 'shelf')
    annex = path.join(yard, 'other', 'annex')
    fs.mkdirSync(path.join(shelf, 'deep', 'er'), { recursive: true })
    fs.mkdirSync(annex, { recursive: true })
    fs.symlinkSync(annex, path.join(shelf, 'annex'))
    fs.symlinkSync(path.join('deep', 'er'), path.join(shelf, 'short'))
  })

  it.each([
    ['annex/../new.md', '../new.md'],
    ['./annex/..//new.md', '../new.md'],
    ['annex/../gone/new.md', '../gone/new.md'],
  ])('`%s` goes up from where the linked folder really is, and is refused', async (text, fromAnnex) => {
    fs.symlinkSync(text, path.join(shelf, 'l.md'))
    const real = path.join(annex, fromAnnex)
    expect(await realpathDeepest(path.join(shelf, 'l.md'))).toBe(real)
    expect(realpathDeepestSync(path.join(shelf, 'l.md'))).toBe(real)
    expect(await asyncReasonOf(resolveInside(shelf, 'l.md', { realpath: true }))).toBe('outside-base')
    expect(reasonOf(() => resolveInsideSync(shelf, 'l.md', { realpath: true }))).toBe('outside-base')
  })

  it('refuses an absolute text and a chain of broken links that do the same', async () => {
    fs.symlinkSync(`${shelf}/annex/../new.md`, path.join(shelf, 'absolute.md'))
    fs.symlinkSync('absolute.md', path.join(shelf, 'chain.md'))
    for (const rel of ['absolute.md', 'chain.md']) {
      expect(await asyncReasonOf(resolveInside(shelf, rel, { realpath: true }))).toBe('outside-base')
      expect(reasonOf(() => resolveInsideSync(shelf, rel, { realpath: true }))).toBe('outside-base')
    }
  })

  it('names the file the disk would make', async () => {
    fs.symlinkSync('short/../new.md', path.join(shelf, 'l.md'))
    const { absolutePath, realPath } = await resolveInsideDetailed(shelf, 'l.md', { realpath: true })
    expect(realPath).toBe(path.join(shelf, 'deep', 'new.md'))
    expect(realpathDeepestSync(absolutePath)).toBe(realPath)
    fs.writeFileSync(absolutePath, 'new')
    expect(fs.readFileSync(realPath, 'utf-8')).toBe('new')
  })

  it('gives up on links in a circle, and on links that multiply', async () => {
    fs.symlinkSync('b.md', path.join(shelf, 'a.md'))
    fs.symlinkSync('a.md', path.join(shelf, 'b.md'))
    fs.symlinkSync('missing', path.join(shelf, 'm0'))
    for (let i = 1; i <= 30; i++) fs.symlinkSync(`m${i - 1}/../m${i - 1}`, path.join(shelf, `m${i}`))
    for (const rel of ['a.md', 'm30']) {
      expect(await asyncReasonOf(resolveInside(shelf, rel, { realpath: true }))).toBe('other:ELOOP')
      expect(reasonOf(() => resolveInsideSync(shelf, rel, { realpath: true }))).toMatch(/^other:ELOOP/)
    }
  })
})

describe('an existing link is followed as the disk follows it, by both versions', () => {
  let shelf: string
  let far: string

  beforeAll(() => {
    shelf = path.join(root, 'decoy-shelf')
    far = path.join(root, 'decoy-far')
    fs.mkdirSync(shelf, { recursive: true })
    fs.mkdirSync(path.join(far, 'deep'), { recursive: true })
    // The same name inside and outside: text that drops `annex/..` lands on the inside one.
    fs.writeFileSync(path.join(shelf, 'note.md'), 'inside')
    fs.writeFileSync(path.join(far, 'note.md'), 'outside')
    fs.symlinkSync(path.join(far, 'deep'), path.join(shelf, 'annex'))
    fs.symlinkSync('annex/../note.md', path.join(shelf, 'l.md'))
  })

  it('refuses a link whose text goes up from a linked folder to a file outside', async () => {
    expect(fs.readFileSync(path.join(shelf, 'l.md'), 'utf8')).toBe('outside')
    expect(realpathDeepestSync(path.join(shelf, 'l.md'))).toBe(path.join(far, 'note.md'))
    expect(await realpathDeepest(path.join(shelf, 'l.md'))).toBe(path.join(far, 'note.md'))
    expect(() => resolveInsideSync(shelf, 'l.md', { realpath: true })).toThrow(PathOutsideBaseError)
    await expect(resolveInside(shelf, 'l.md', { realpath: true })).rejects.toBeInstanceOf(PathOutsideBaseError)
  })

  it('agrees, sync and async, on a base spelled in another letter case', async () => {
    const respelled = path.join(root, 'DECOY-SHELF')
    // Only a disk that ignores case reaches the same folder by this spelling.
    if (!fs.existsSync(respelled)) return
    fs.mkdirSync(path.join(shelf, 'sub'), { recursive: true })
    fs.symlinkSync(path.join(shelf, 'sub'), path.join(shelf, 'inhop'))
    const viaAsync = await resolveInside(respelled, 'inhop/new.md', { realpath: true })
    expect(resolveInsideSync(respelled, 'inhop/new.md', { realpath: true })).toBe(viaAsync)
  })
})

describe('mustExist', () => {
  it('throws ENOENT for a missing path after containment passes', async () => {
    expect(await asyncReasonOf(resolveInside(base, 'fonts/missing.woff2', { mustExist: true }))).toBe('other:ENOENT')
    await expect(resolveInside(base, 'fonts/a.woff2', { mustExist: true })).resolves.toBe(
      path.join(base, 'fonts', 'a.woff2')
    )
    expect(reasonOf(() => resolveInsideSync(base, 'fonts/missing.woff2', { mustExist: true }))).toMatch(/^other:ENOENT/)
  })
})

describe('locateEntry', () => {
  it('follows the links in the folder and not the entry itself', async () => {
    await expect(locateEntry(base, path.join(base, 'escape-file')))
      .resolves.toEqual({ entryPath: path.join(base, 'escape-file'), inside: true })
    await expect(locateEntry(base, path.join(base, 'fonts-alias', 'new.woff2')))
      .resolves.toEqual({ entryPath: path.join(base, 'fonts', 'new.woff2'), inside: true })
  })

  it('finds an entry outside the base though it leads back in', async () => {
    const back = path.join(outside, 'back.woff2')
    fs.symlinkSync(path.join(base, 'fonts', 'a.woff2'), back)
    // The entry is under a link that leaves the base, so what it leads to passes and it does not.
    await expect(resolveInside(base, 'escape-dir/back.woff2', { realpath: true })).resolves.toBeTruthy()
    await expect(locateEntry(base, path.join(base, 'escape-dir', 'back.woff2')))
      .resolves.toEqual({ entryPath: back, inside: false })
    fs.unlinkSync(back)
  })

  it('compares with the real base, and the base is not an entry inside itself', async () => {
    const doorway = path.join(root, 'doorway')
    fs.symlinkSync(base, doorway)
    expect((await locateEntry(doorway, path.join(doorway, 'fonts'))).inside).toBe(true)
    expect((await locateEntry(base, base)).inside).toBe(false)
  })
})
