/**
 * The In Their Own Words gate (`shouldRehearseImpersonatedLine`).
 *
 * Five rules decide whether a composer submit becomes a rehearsal. Four of them
 * are about staying out of the way: an owner seat has no voice of its own to
 * consult, an attachment-only send has nothing to restate, a Carina address is
 * machinery rather than a line, and a "Send as written" resubmit has already
 * been through the dialog once.
 */

import { shouldRehearseImpersonatedLine } from '@/lib/ui/salon/impersonation-voice'
import type { ShouldRehearseArgs } from '@/lib/ui/salon/impersonation-voice'

const IMPERSONATED = 'seat-evangeline'

function args(over: Partial<ShouldRehearseArgs> = {}): ShouldRehearseArgs {
  return {
    mode: 'ask',
    seat: { id: IMPERSONATED, type: 'CHARACTER', controlledBy: 'llm' },
    impersonatingParticipantIds: [IMPERSONATED],
    text: 'I tell him I will take the job.',
    hasAttachmentsOnly: false,
    bypassOnce: false,
    ...over,
  }
}

describe('shouldRehearseImpersonatedLine', () => {
  it('fires for an impersonated character seat with prose', () => {
    expect(shouldRehearseImpersonatedLine(args())).toBe(true)
  })

  describe('rule 1 — the instance setting', () => {
    it('never fires when the mode is off', () => {
      expect(shouldRehearseImpersonatedLine(args({ mode: 'off' }))).toBe(false)
    })

    it('fires under ask (the dialog opens, but no model is called yet)', () => {
      expect(shouldRehearseImpersonatedLine(args({ mode: 'ask' }))).toBe(true)
    })

    it('fires under always', () => {
      expect(shouldRehearseImpersonatedLine(args({ mode: 'always' }))).toBe(true)
    })
  })

  describe('rule 2 — the seat', () => {
    it('never fires with no speaking seat at all', () => {
      expect(shouldRehearseImpersonatedLine(args({ seat: null }))).toBe(false)
    })

    it('never fires for a seat that is not in the overlay', () => {
      expect(
        shouldRehearseImpersonatedLine(args({ impersonatingParticipantIds: ['seat-someone-else'] })),
      ).toBe(false)
    })

    it('never fires for the owner persona, even when it is also in the overlay', () => {
      expect(
        shouldRehearseImpersonatedLine(
          args({ seat: { id: IMPERSONATED, type: 'CHARACTER', controlledBy: 'user' } }),
        ),
      ).toBe(false)
    })
  })

  describe('rule 3 — there has to be something to restate', () => {
    it('never fires on empty text', () => {
      expect(shouldRehearseImpersonatedLine(args({ text: '' }))).toBe(false)
    })

    it('never fires on whitespace alone', () => {
      expect(shouldRehearseImpersonatedLine(args({ text: '   \n\t ' }))).toBe(false)
    })

    it('never fires on an attachment-only send', () => {
      expect(
        shouldRehearseImpersonatedLine(args({ text: '', hasAttachmentsOnly: true })),
      ).toBe(false)
    })
  })

  describe('rule 4 — Carina addresses are machinery', () => {
    it('never fires on a public Carina address', () => {
      expect(
        shouldRehearseImpersonatedLine(args({ text: '@Evangeline: what year is it?' })),
      ).toBe(false)
    })

    it('never fires on a whispered Carina address', () => {
      expect(
        shouldRehearseImpersonatedLine(args({ text: '@Evangeline? what year is it?' })),
      ).toBe(false)
    })

    it('still fires on an @name that is not a Carina address', () => {
      expect(
        shouldRehearseImpersonatedLine(args({ text: 'I look at @Evangeline and say nothing.' })),
      ).toBe(true)
    })
  })

  describe('rule 5 — bypass once', () => {
    it('lets a "Send as written" resubmit straight through', () => {
      expect(shouldRehearseImpersonatedLine(args({ bypassOnce: true }))).toBe(false)
    })
  })

  describe('an established fact (Deus Ex Machina)', () => {
    it('is never rewritten in character: the exact words are what is true', () => {
      expect(shouldRehearseImpersonatedLine(args({ establishedFact: true }))).toBe(false)
      expect(shouldRehearseImpersonatedLine(args({ mode: 'always', establishedFact: true }))).toBe(false)
    })
  })
})
