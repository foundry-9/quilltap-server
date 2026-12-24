/**
 * What an empty prose field shows: an example when the hint has one, else the
 * helper line. The length limits on the physical
 * description's prompts, which the character counters hold the writer to.
 */

import { PHYSICAL_PROMPT_VARIANTS, placeholderFromHint } from '@/lib/ui/character/prose-fields'

describe('placeholderFromHint', () => {
  it('offers the example', () => {
    expect(placeholderFromHint({ helper: 'Who they are.', example: 'A lamplighter.' } as never)).toBe(
      'For instance: A lamplighter.',
    )
  })

  it('falls back to the helper', () => {
    expect(placeholderFromHint({ helper: 'Who they are.' } as never)).toBe('Who they are.')
    expect(placeholderFromHint({ helper: 'Who they are.', example: '' } as never)).toBe('Who they are.')
  })
})

describe('PHYSICAL_PROMPT_VARIANTS', () => {
  it('limits each prompt, and leaves the full description unlimited', () => {
    expect(Object.fromEntries(PHYSICAL_PROMPT_VARIANTS.map((v) => [v.field, v.max]))).toEqual({
      headAndShouldersPrompt: 500,
      shortPrompt: 350,
      mediumPrompt: 500,
      longPrompt: 750,
      completePrompt: 1000,
      fullDescription: undefined,
    })
  })
})
