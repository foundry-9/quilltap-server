/**
 * The `includeArchived` parameter on a scenario list's address.
 */

import { withArchivedParam } from '@/lib/ui/scenario/archived-query'

describe('withArchivedParam', () => {
  it('leaves the address alone while archived are hidden', () => {
    expect(withArchivedParam('/a?x=1', false)).toBe('/a?x=1')
  })

  it('starts or extends the query string', () => {
    expect(withArchivedParam('/a', true)).toBe('/a?includeArchived=true')
    expect(withArchivedParam('/a?x=1', true)).toBe('/a?x=1&includeArchived=true')
  })
})
