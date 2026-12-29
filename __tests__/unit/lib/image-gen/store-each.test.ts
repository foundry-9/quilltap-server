/**
 * `storeEachPicture` (`lib/image-gen/store-each.ts`), the one place where a
 * batch of pictures can succeed in part (L094), and the gate that keeps every
 * path that stores a batch going through it.
 */

import { generatedPicturesText, lostPicturesNotice } from '@/lib/image-gen/generation-record'
import { NoPicturesError, storeEachPicture } from '@/lib/image-gen/store-each'
import { defineFence, hitAt } from '../../../helpers/fence'

describe('storeEachPicture', () => {
  it('stores every picture it can, in order, and counts the rest', async () => {
    const outcome = await storeEachPicture(['a', '', 'c', 'd'], async (picture, index) => {
      // The first is the slowest: the order is the provider's, not the finish's.
      await new Promise((resolve) => setTimeout(resolve, index === 0 ? 5 : 0))
      if (!picture) throw new NoPicturesError()
      if (picture === 'd') throw new Error('disk I/O error')
      return `${picture}${index}`
    })

    expect(outcome.stored).toEqual(['a0', 'c2'])
    expect(outcome.failed).toBe(2)
  })

  it('gives the reason that was not an empty picture, when there is one', async () => {
    const refusal = new Error('The store is in a folder.')
    const outcome = await storeEachPicture(['', 'b'], async (picture) => {
      throw picture ? refusal : new NoPicturesError()
    })
    expect(outcome).toEqual({ stored: [], failed: 2, reason: refusal })
  })

  it.each([[[]], [undefined]])('has a reason when the provider sent no pictures: %j', async (images) => {
    const store = jest.fn()
    const outcome = await storeEachPicture(images, store)
    expect(outcome).toEqual({ stored: [], failed: 0, reason: expect.any(NoPicturesError) })
    expect(store).not.toHaveBeenCalled()
  })

  it('counts a store function that throws before it waits', async () => {
    const outcome = await storeEachPicture(['a', 'b'], ((picture: string) => {
      if (picture === 'a') throw new Error('at once')
      return Promise.resolve(picture)
    }))
    expect(outcome).toMatchObject({ stored: ['b'], failed: 1 })
  })
})

describe('the sentences', () => {
  it('counts one and many', () => {
    expect(generatedPicturesText(3, 0)).toBe('Generated 3 image(s)')
    expect(generatedPicturesText(1, 1)).toBe('Generated 1 image(s). 1 more picture came back empty or could not be saved.')
    expect(lostPicturesNotice(1)).toMatch(/^One further picture was lost/)
    expect(lostPicturesNotice(2)).toMatch(/^2 further pictures were lost/)
  })
})

const DOOR = 'storeEachPicture (lib/image-gen/store-each.ts)'
const WRITERS = ['server/routes/v1/images/route.ts', 'lib/tools/handlers/image-generation-handler.ts'] as const

defineFence({
  name: "an answer's pictures are not stored all or nothing",
  door: DOOR,
  roots: ['lib', 'server'],
  sees: [WRITERS[0], WRITERS[1]],
  find: /Promise\.all\(\s*\(?[\w.?]*\b(?:images|pictures)(?:\s*\?\?\s*\[\]\s*\))?\s*\??\.map\(/,
  catches: [
    'await Promise.all(\n  response.images.map(async (image) => save(image)))',
    'const saving = Promise.all((answer.images ?? []).map(save))',
  ],
  passes: ['await storeEachPicture(response.images, save)', 'await Promise.all(ids.map(load))'],
})

defineFence({
  name: "a file that writes to the Lantern's tool folder stores through the door",
  door: DOOR,
  roots: ['lib', 'server'],
  sees: [WRITERS[0], WRITERS[1]],
  find: (file) => {
    if (/\bstoreEachPicture\(/.test(file.code)) return []
    return [...file.code.matchAll(/subfolder:\s*['"]tool['"]/g)].map((match) => hitAt(file, match.index, match[0].length))
  },
  catches: ["await writeLanternBackgroundToMountStore({ filename, content, contentType, subfolder: 'tool' })"],
  passes: [
    "await storeEachPicture(images, (image) => writeLanternBackgroundToMountStore({ ...image, subfolder: 'tool' }))",
    "await writeLanternBackgroundToMountStore({ filename, content, contentType, subfolder: 'generated' })",
  ],
})
