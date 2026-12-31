/**
 * Records every call of `fs` and `fs.promises` that looks at something under a folder:
 * the gate on "a store that is out of sight is not looked at on disk" (refactor 5.1, S9.P33).
 *
 * Counted: any function given a path below the folder (either of its paths, for a copy, a
 * rename or a link), and a listing or a watch of the folder itself. Not counted: a `stat`,
 * an `access` or a `realpath` of the folder itself, which says whether the folder is there and
 * nothing of what it holds.
 *
 * It sees what this process asks of `fs`, by any import but `import * as fs` and a named import
 * beside the default one, which keep the functions as they were (no module of `lib/` or `server/` that
 * reads a store has one). A path that is handed to a native library, or a look
 * from another process, is not seen.
 */

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const LISTS = /^(readdir|opendir|glob|watch|watchFile|cp)(Sync)?$/
/** Not looks: the classes, which begin with a capital, and the end of a watch. */
const NO_LOOK = /^[A-Z]|^unwatchFile$/

const pathOf = (value: unknown): string | null =>
  typeof value === 'string' ? path.resolve(value)
    : Buffer.isBuffer(value) ? path.resolve(value.toString())
      : value instanceof URL && value.protocol === 'file:' ? fileURLToPath(value)
        : null

/** Where in the code the look came from, so that a failure says what to mend. */
function askedBy(): string {
  const frames = (new Error().stack ?? '').split('\n').slice(1)
  return frames.filter((line) => /\/(lib|server)\//.test(line) && !/node_modules/.test(line)).slice(0, 3)
    .map((line) => line.trim().replace(/^at /, '').replace(/\(?\S*?\/((?:lib|server)\/)/, '($1')).join(' < ')
}

/**
 * Runs something, and answers with every look it took under the folder: the function, the
 * path below the folder, and who asked. One at a time.
 */
export async function looksUnder<T>(folder: string, run: () => Promise<T>): Promise<{ answer: T; looks: string[] }> {
  const base = path.resolve(folder)
  const looks: string[] = []
  const undo: Array<() => void> = []
  for (const [prefix, target] of [['', fs], ['promises.', fs.promises]] as Array<[string, Record<string, unknown>]>) {
    for (const name of Object.keys(target)) {
      const real = target[name]
      if (NO_LOOK.test(name) || typeof real !== 'function') continue
      const wrapped = function (this: unknown, ...args: unknown[]) {
        for (const at of args.slice(0, 2).map(pathOf)) {
          if (at === null) continue
          const below = path.relative(base, at)
          const under = below !== '' && below !== '..' && !below.startsWith(`..${path.sep}`)
          if (under || (below === '' && LISTS.test(name))) looks.push(`${prefix}${name} ${below || '.'} by ${askedBy()}`)
        }
        return (real as (...given: unknown[]) => unknown).apply(this, args)
      }
      // `realpath.native`, and the promisified form that `util.promisify` looks for.
      for (const key of Reflect.ownKeys(real)) {
        if (!(key in wrapped)) Object.defineProperty(wrapped, key, Object.getOwnPropertyDescriptor(real, key)!)
      }
      target[name] = wrapped
      undo.push(() => { target[name] = real })
    }
  }
  try {
    return { answer: await run(), looks }
  } finally {
    for (const restore of undo) restore()
  }
}

/** Runs something, and fails if it looked at anything under the folder. */
export async function withoutALookUnder<T>(folder: string, run: () => Promise<T>): Promise<T> {
  const { answer, looks } = await looksUnder(folder, run)
  if (looks.length > 0) throw new Error(`Looked under the folder of a store that is out of sight:\n${[...new Set(looks)].join('\n')}`)
  return answer
}
