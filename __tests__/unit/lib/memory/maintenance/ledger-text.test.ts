/** How a memory maintenance run reads: phases, reasons, time and summary line. */

import { PHASE_LABELS, REASON_TEXT, summaryLine, when } from '@/lib/memory/maintenance/ledger-text'
import type { MaintenanceSummary } from '@/lib/memory/maintenance/types'

const line = (parts: Record<string, unknown>) => summaryLine(parts as unknown as MaintenanceSummary)

describe('ledger text', () => {
  it('names the phases and reasons', () => {
    expect(PHASE_LABELS['fold-near-duplicates']).toBe('Fold near-duplicates')
    expect(PHASE_LABELS.demote).toBe('Demote over the cap')
    expect(PHASE_LABELS.mirror).toBe('Refresh the Commonplace files')
    expect([REASON_TEXT.scheduled, REASON_TEXT.watermark, REASON_TEXT.manual]).toEqual([
      'daily round',
      'nearing the cap',
      'by hand',
    ])
  })

  it('writes a time, or the text as given when it is none', () => {
    const iso = '2026-03-01T12:00:00.000Z'
    expect(when(iso)).toBe(new Date(iso).toLocaleString())
    expect(when('long ago')).toBe('long ago')
  })

  it('says why a character was skipped', () => {
    expect(line({ skippedReason: 'archived', fold: { folded: 1 } })).toBe('skipped: the character is archived')
    expect(line({ skippedReason: 'not-found' })).toBe('skipped: character not found')
  })

  it('joins what each phase did', () => {
    expect(
      line({
        fold: { folded: 4 },
        consolidation: { digestsCreated: 2, digestsUpdated: 1, membersSuperseded: 9 },
        demote: { demoted: 100, demotable: 2100, cap: 2000 },
        retire: { retired: 5 },
      }),
    ).toBe('4 folded · 3 digests, 9 superseded · 100 archived (2100/2000 counted) · 5 let go')
  })

  it('says why consolidation was skipped, and when nothing was done', () => {
    expect(line({ consolidation: { skippedReason: 'disabled' } })).toBe('consolidation skipped (disabled)')
    expect(line({})).toBe('nothing to do')
  })
})
