'use client'

/**
 * RaisedHandChip — where the operator's raised hand stands.
 *
 * Sits in the composer's chip row beside the pending Informs. While the hand
 * is up it says so (and, once the server has taken it, who is weighing it);
 * afterwards it says how it was answered — a yield, a decline, or a room that
 * fell quiet before anyone was asked — until the operator dismisses it or
 * speaks again. The state lives in `useSSEStreaming` (`RaisedHandStatus`).
 */

import { Icon } from '@/components/ui/icon'
import { Tooltip } from '@/components/ui/Tooltip'
import type { RaisedHandStatus } from '../hooks/useSSEStreaming'
// The chip's words moved to `lib/ui/salon/raised-hand.ts`, which the Angular Salon shares (5.0 port).
import { describeRaisedHand } from '@/lib/ui/salon/raised-hand'

interface RaisedHandChipProps {
  status: RaisedHandStatus | null
  /** Lower a hand that is still up. */
  onLower: () => void
  /** Put away an outcome note. */
  onDismiss: () => void
}

export function RaisedHandChip({ status, onLower, onDismiss }: Readonly<RaisedHandChipProps>) {
  // The live region stays mounted so each step is announced as it changes.
  return (
    <div aria-live="polite">
      {status && (() => {
        const { label, lowers } = describeRaisedHand(status)
        const waiting = status.kind === 'asked'
        return (
          <div className="qt-chat-attachment-list mb-2">
            <div className="qt-chat-tool-result-chip" data-hand-state={status.kind}>
              <Icon
                name="hand-raised"
                className="qt-chat-attachment-chip-icon qt-chat-attachment-chip-icon-info"
              />
              <span className="qt-text">{label}</span>
              {!waiting && (
                <Tooltip content={lowers ? 'Lower your hand' : 'Dismiss'}>
                  <button
                    type="button"
                    onClick={lowers ? onLower : onDismiss}
                    className="qt-chat-attachment-chip-remove"
                    aria-label={lowers ? 'Lower your hand' : 'Dismiss the raised-hand note'}
                  >
                    <Icon name="close" className="w-4 h-4" />
                  </button>
                </Tooltip>
              )}
            </div>
          </div>
        )
      })()}
    </div>
  )
}

export default RaisedHandChip
