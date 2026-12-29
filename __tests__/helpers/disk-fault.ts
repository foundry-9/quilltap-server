/**
 * A disk that does not answer for one path: every way `realpathDeepest`
 * (`lib/paths/resolve-inside.ts`) looks at it fails with `code`, as a read of a
 * failing drive or a dropped network share does. Other paths are read as usual.
 *
 * `times` ends the fault after that many looks (one look is a `realpath` and,
 * where that is swallowed, an `lstat`). One path at a time. Undo it with `jest.restoreAllMocks()`.
 */

import fsp from 'fs/promises'

export function failDiskReadsOf(target: string, { code = 'EIO', times = Infinity }: { code?: string; times?: number } = {}): void {
  for (const call of ['realpath', 'lstat'] as const) {
    const real = fsp[call].bind(fsp) as (...args: unknown[]) => Promise<unknown>
    let left = times
    jest.spyOn(fsp, call).mockImplementation((async (...args: unknown[]) => {
      if (args[0] !== target || left <= 0) return real(...args)
      left -= 1
      throw Object.assign(new Error(`${code}: i/o error, ${call} '${target}'`), { code, path: target, syscall: call })
    }) as never)
  }
}
