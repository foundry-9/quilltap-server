/**
 * The words of a hand-asked maintenance run: which phases a person picks and
 * whom a cluster of notes is about.
 */

import { bucketLabel, PICKABLE_PHASES } from '@/lib/ui/memory/maintenance-run'

const cluster = (bucket: unknown) => ({ bucket }) as never

describe('maintenance run', () => {
  it('lets a person pick every phase but the mirror, in running order', () => {
    expect(PICKABLE_PHASES).toEqual(['fold-near-duplicates', 'consolidate', 'demote', 'retire'])
  })

  it('names whom a cluster is about', () => {
    expect(bucketLabel(cluster({ kind: 'self' }))).toBe('About themselves')
    expect(bucketLabel(cluster({ kind: 'other', subjectName: 'Perpetua' }))).toBe('About Perpetua')
    expect(bucketLabel(cluster({ kind: 'general' }))).toBe('About no one in particular')
  })
})
