/** The edges of the dice grammar: the modifier's bound on both sides, capitals in prose, and no leading junk. */

import { MAX_DICE_MODIFIER, parseDiceNotation, scanDiceNotation } from '@/lib/pascal/dice-notation'

describe('dice notation edges', () => {
  it.each([MAX_DICE_MODIFIER, -MAX_DICE_MODIFIER])('takes a modifier of %d', (modifier) => {
    const sign = modifier > 0 ? '+' : '-'
    expect(parseDiceNotation(`1d6${sign}${MAX_DICE_MODIFIER}`)).toEqual({ count: 1, sides: 6, modifier })
  })

  it('refuses a penalty beyond the bound', () => {
    expect(parseDiceNotation(`1d6-${MAX_DICE_MODIFIER + 1}`)).toBeNull()
  })

  it('finds capitals in prose', () => {
    expect(scanDiceNotation('Roll 2D6 now').map((f) => f.matchText)).toEqual(['2D6'])
  })

  it('refuses a string with words before the notation', () => {
    expect(parseDiceNotation('roll 3d6')).toBeNull()
  })
})
