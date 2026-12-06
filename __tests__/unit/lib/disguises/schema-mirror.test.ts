/**
 * @jest-environment node
 *
 * The published mirror `public/schemas/qtap-disguise.schema.json` agrees with
 * `DisguiseEntrySchema`, the runtime source of truth: what one accepts the
 * other accepts, and what one refuses the other refuses. Formats are not
 * asserted by the mirror's validator (`strict: false`, no format plugin), so
 * the cases below differ in shape, not in format.
 */

import Ajv2020 from 'ajv/dist/2020'

import { DisguiseEntrySchema } from '@/lib/schemas/disguise.types'
import mirror from '@/public/schemas/qtap-disguise.schema.json'

const ajv = new Ajv2020({ strict: false, allErrors: true })
const validate = ajv.compile(mirror)

const BASE = {
  id: 'd1111111-1111-4111-8111-111111111111',
  name: 'Count Orlov',
  createdAt: '2026-12-02T00:00:00.000Z',
  updatedAt: '2026-12-02T00:00:00.000Z',
}

const FULL = {
  ...BASE,
  aliases: ['the Count'],
  pronouns: { subject: 'he', object: 'him', possessive: 'his' },
  age: 54,
  physicalPrompts: { headAndShoulders: 'a monocle', short: null },
  humanoid: true,
  outfit: ['Evening dress'],
  imageFileId: null,
  metadata: { era: 'jazz' },
  archivedAt: null,
  identity: 'A count.',
  description: null,
  physicalDescription: 'Tall.',
  wearerNotes: 'Roll your Rs.',
  folder: 'Nobility',
}

const both = (value: unknown) => ({ zod: DisguiseEntrySchema.safeParse(value).success, mirror: validate(value) as boolean })

it.each([
  ['the narrowest disguise', BASE],
  ['every field', FULL],
])('both accept %s', (_label, value) => {
  expect(both(value)).toEqual({ zod: true, mirror: true })
})

it.each([
  ['an unknown key', { ...BASE, monocle: true }],
  ['no name', { ...BASE, name: undefined }],
  ['a name of 101 characters', { ...BASE, name: 'x'.repeat(101) }],
  ['21 aliases', { ...BASE, aliases: Array.from({ length: 21 }, (_, i) => `a${i}`) }],
  ['a fractional age', { ...BASE, age: 3.5 }],
  ['a negative age', { ...BASE, age: -1 }],
  ['half a set of pronouns', { ...BASE, pronouns: { subject: 'he' } }],
  ['an unknown image prompt', { ...BASE, physicalPrompts: { portrait: 'x' } }],
  ['a head-and-shoulders prompt over its limit', { ...BASE, physicalPrompts: { headAndShoulders: 'x'.repeat(501) } }],
  ['a humanoid that is not a boolean', { ...BASE, humanoid: 'yes' }],
  ['an outfit that is not a list', { ...BASE, outfit: 'Evening dress' }],
])('both refuse %s', (_label, value) => {
  expect(both(value)).toEqual({ zod: false, mirror: false })
})

it('names every key the Zod schema has, and no other', () => {
  expect(Object.keys(mirror.properties).sort()).toEqual(Object.keys(DisguiseEntrySchema.shape).sort())
})
