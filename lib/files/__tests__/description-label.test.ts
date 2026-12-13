/**
 * @jest-environment node
 *
 * `isDescriptionLabel` (#661): the one predicate for "this caption is a
 * label, not a description" — the stub forms bug 132 found on generated
 * pictures. `describe_image` with `look: true` looks past a label.
 */

import { isDescriptionLabel } from '../description-label'

describe('isDescriptionLabel', () => {
  it.each([
    'Story background for: Supper at the Lodge',
    'Story background for: A scene in the conservatory, with rain',
    '  Story background for: Padded  ',
    'Velvet opera cloak — wardrobe portrait',
    'Mabel Thorncastle — wardrobe portrait',
    'Riding boots - wardrobe portrait',
  ])('matches the stub %p', (text) => {
    expect(isDescriptionLabel(text)).toBe(true)
  })

  it.each([
    'A woman in a velvet cloak stands by a rain-streaked window.',
    'Mabel by the sundial, holding a lantern.',
    'The story background for the conservatory scene, painted at dusk.',
    'A wardrobe portrait of a cloak, hung on a brass hook in an attic.',
  ])('does not match the caption %p', (text) => {
    expect(isDescriptionLabel(text)).toBe(false)
  })

  it('is false for blank or missing text', () => {
    expect(isDescriptionLabel('')).toBe(false)
    expect(isDescriptionLabel('   ')).toBe(false)
    expect(isDescriptionLabel(null)).toBe(false)
    expect(isDescriptionLabel(undefined)).toBe(false)
  })
})
