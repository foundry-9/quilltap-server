/**
 * The progression editor's wrong-bracket warning: a known placeholder written
 * in parentheses, single braces or square brackets is left verbatim by
 * substitution, so the editor names it.
 */
import { endOnlyPlaceholdersIn, misbracketedPlaceholder } from '@/components/characters/progressions/ProgressionEditorModal'

describe('misbracketedPlaceholder', () => {
  it('names a known placeholder in double parentheses', () => {
    expect(misbracketedPlaceholder('((description)): ((elapsedWhole))')).toBe('description')
  })

  it('names one in single braces or double square brackets', () => {
    expect(misbracketedPlaceholder('You are {elapsedWhole} along')).toBe('elapsedWhole')
    expect(misbracketedPlaceholder('Due in [[remaining]].')).toBe('remaining')
  })

  it('is quiet for correct braces, unknown names and plain parentheses', () => {
    expect(misbracketedPlaceholder('{{description}} You are {{elapsedWhole}} along.')).toBeNull()
    expect(misbracketedPlaceholder('((nonsense)) and (elapsed time)')).toBeNull()
    expect(misbracketedPlaceholder('')).toBeNull()
  })
})

describe('endOnlyPlaceholdersIn', () => {
  it('lists the placeholders an open-ended progression leaves blank, once each, in order', () => {
    expect(endOnlyPlaceholdersIn('Due in {{remaining}}; {{percent}}% — {{remaining}} at {{end}}')).toEqual([
      'remaining',
      'percent',
      'end',
    ])
  })

  it('is empty when only time-since placeholders are used', () => {
    expect(endOnlyPlaceholdersIn('{{description}} You are {{elapsedWhole}} along since {{start}}.')).toEqual([])
  })
})
