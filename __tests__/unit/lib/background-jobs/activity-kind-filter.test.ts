/** The Tasks Queue's kind filter as a deep link asks for it. */

import { ACTIVITY_KINDS } from '@/lib/background-jobs/activity-kinds'
import { kindFilterFrom } from '@/lib/background-jobs/activity-kind-filter'

describe('kindFilterFrom', () => {
  it.each([...ACTIVITY_KINDS])('keeps the known kind %s', (kind) => {
    expect(kindFilterFrom(kind)).toBe(kind)
  })

  it.each([undefined, null, '', 'all', 'weather', 'Memory'])('reads %j as All', (value) => {
    expect(kindFilterFrom(value)).toBe('all')
  })
})
