/**
 * A disk that fills up while one text is being written.
 *
 * `fillDiskAt(text)` lets every write through but the ones of that text: half of
 * it lands and the call then fails with `ENOSPC`, as `write(2)` does. The file
 * is a real one and the half is really in it. It covers the two calls a writer
 * can make, `fs.writeFile(path, …)` and `handle.writeFile(…)`, so a test says
 * the same of code that opens the file itself and of code that does not.
 *
 * `jest.restoreAllMocks()` empties the disk again.
 */

import { promises as fs } from 'fs'

type WriteFile = (this: unknown, target: unknown, data: unknown, options?: unknown) => Promise<void>

const full = () => Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC', errno: -28, syscall: 'write' })

const bytesOf = (data: unknown): Buffer => (typeof data === 'string' ? Buffer.from(data, 'utf-8') : Buffer.from(data as Uint8Array))

/**
 * Run `act` once, right after the first `fsync` for which `isNow` answers true:
 * between a write that has landed and whatever its writer does next.
 */
export async function afterSync(isNow: () => Promise<boolean>, act: () => Promise<void>): Promise<void> {
  const probe = await fs.open(__filename, 'r')
  const handles = Object.getPrototypeOf(probe) as { sync: () => Promise<void> }
  await probe.close()
  const real = handles.sync
  let done = false
  jest.spyOn(handles, 'sync').mockImplementation(async function (this: unknown) {
    await real.call(this)
    if (done || !(await isNow())) return
    done = true
    await act()
  })
}

/** @param onHalf runs when half of the text is on disk, before the failure: what somebody else would see then */
export async function fillDiskAt(text: string, onHalf?: () => Promise<void>): Promise<void> {
  const isIt = (data: unknown): boolean => bytesOf(data).equals(Buffer.from(text, 'utf-8'))
  const half = Buffer.from(text, 'utf-8').subarray(0, Math.ceil(Buffer.byteLength(text) / 2))

  const probe = await fs.open(__filename, 'r')
  const handles = Object.getPrototypeOf(probe) as { writeFile: (data: unknown, options?: unknown) => Promise<void> }
  await probe.close()
  const realOfHandle = handles.writeFile
  jest.spyOn(handles, 'writeFile').mockImplementation(async function (this: unknown, data: unknown, options?: unknown) {
    if (!isIt(data)) return realOfHandle.call(this, data, options)
    await realOfHandle.call(this, half)
    await onHalf?.()
    throw full()
  })

  const real = fs.writeFile as unknown as WriteFile
  jest.spyOn(fs, 'writeFile').mockImplementation((async (target: unknown, data: unknown, options?: unknown) => {
    if (!isIt(data)) return real.call(fs, target, data, options)
    await real.call(fs, target, half, options)
    await onHalf?.()
    throw full()
  }) as never)
}
