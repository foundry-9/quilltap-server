/** The recorder of looks under a folder sees each way that the code asks the disk. */

import fsDefault from 'fs'
import { lstat } from 'fs/promises'
import os from 'os'
import path from 'path'

import { looksUnder, withoutALookUnder } from '../../helpers/disk-looks'

const fs = fsDefault.promises
let root: string
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'looks-'))
  await fs.writeFile(path.join(root, 'a.txt'), 'a')
})
afterEach(() => fs.rm(root, { recursive: true, force: true }))

const LOOKS: Array<[string, () => unknown]> = [
  ['a read', () => fs.readFile(path.join(root, 'a.txt'))],
  ['a named import', () => lstat(path.join(root, 'a.txt'))],
  ['a file that is not there', () => fs.stat(path.join(root, 'b.txt')).catch(() => null)],
  ['a path that goes round', () => fs.access(`${root}/x/../a.txt`).catch(() => null)],
  ['a synchronous look', () => fsDefault.existsSync(path.join(root, 'a.txt'))],
  ['the native realpath', () => fsDefault.realpathSync(path.join(root, 'a.txt'))],
  ['a listing of the folder itself', () => fs.readdir(root)],
  ['a watch of the folder itself', () => fsDefault.watch(root).close()],
  ['the second path of a copy', () => fs.copyFile(__filename, path.join(root, 'c.txt'))],
  ['a stream', () => new Promise((resolve) => fsDefault.createReadStream(path.join(root, 'a.txt')).on('close', () => resolve(null)).resume())],
]

it.each(LOOKS)('counts %s', async (_what, look) => {
  expect((await looksUnder(root, async () => look())).looks).not.toEqual([])
  await expect(withoutALookUnder(root, async () => look())).rejects.toThrow(/Looked under the folder/)
})

it('does not count whether the folder is there, a look beside it, or one after it has ended', async () => {
  expect(await withoutALookUnder(root, async () => {
    await fs.stat(root)
    await fs.realpath(root)
    await fs.stat(`${root}-beside`).catch(() => null)
    return 'done'
  })).toBe('done')
  const { looks } = await looksUnder(root, async () => undefined)
  await fs.readFile(path.join(root, 'a.txt'))
  expect(looks).toEqual([])
})
