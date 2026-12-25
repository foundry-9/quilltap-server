/**
 * `progressKeyTitle` (`lib/ui/custom-tools/conditions`); `withRefAt`
 * (`lib/ui/custom-tools/effects`).
 */

import { progressKeyTitle } from '@/lib/ui/custom-tools/conditions'
import { withRefAt } from '@/lib/ui/custom-tools/effects'

describe('progressKeyTitle', () => {
  it('titles a progress key with its fields and its ending', () => {
    expect(progressKeyTitle('never matches')).toMatch(/^A progression of the invoking character, keyed "<id>\.<field>" — percent, .*\. A progression they do not carry never matches\.$/)
  })
})

describe('withRefAt', () => {
  it('sets one row, an empty list being one blank row', () => {
    expect(withRefAt([], 0, 'x')).toEqual(['x'])
    expect(withRefAt(['a', 'b'], 1, 'c')).toEqual(['a', 'c'])
  })

})
