/**
 * Which work is let into a store that takes no write (`write-through.ts`): the wake of
 * a character opens that character's own vault, and no frozen store (S10.P8).
 */
import { writeThroughReason, writingThrough } from '@/lib/mount-index/write-through'

const past = (id: string) => [writeThroughReason(id, 'frozen'), writeThroughReason(id, 'archived')]

it('ordinary work is let through nowhere', () => {
  expect(past('vault')).toEqual([undefined, undefined])
})

it('a restore is let into a frozen store and an archived character\'s vault', async () => {
  await writingThrough('restore', async () => expect(past('vault')).toEqual(['restore', 'restore']))
})

it('a wake is let into its own vault alone, and not when that is frozen', async () => {
  await writingThrough('wake', async () => {
    expect(past('vault')).toEqual([undefined, 'wake'])
    expect(past('other')).toEqual([undefined, undefined])
  }, (id) => id === 'vault')
})

it('an import inside a wake keeps what the wake opens, and adds its own stores', async () => {
  await writingThrough('wake', () => writingThrough('import', async () => {
    expect(past('vault')).toEqual([undefined, 'wake'])
    expect(past('made')).toEqual(['import', 'import'])
  }, (id) => id === 'made'), (id) => id === 'vault')
})

it('work that outlives the scope it was started in is let through no longer', async () => {
  let go!: () => void
  const held = new Promise<void>((resolve) => { go = resolve })
  let late!: Promise<unknown>
  await writingThrough('wake', () => writingThrough('import', async () => {
    late = held.then(() => past('vault'))
  }))
  go()
  expect(await late).toEqual([undefined, undefined])
})
