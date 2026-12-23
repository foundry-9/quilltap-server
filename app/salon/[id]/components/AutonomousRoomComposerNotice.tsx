'use client'

/**
 * Drawn in place of the composer in an autonomous room (#670). Nobody has a
 * seat in a room and its runner never waits for the operator, so there is
 * nothing to type into. What the operator may properly do there is offered
 * instead:
 *
 * - the run controls (Start / Pause / Resume, and Stop), the same ones the
 *   toolbar badge and the Settings card carry;
 * - Inform the cast, which in a room is a record for the cast, not a voice;
 * - an announcement, and a standalone image;
 * - Edit Enclave, for the room's schedule and limits;
 * - taking over a character, which turns the room into an ordinary chat for
 *   good — the caller confirms that before anything changes.
 *
 * Design of record: docs/developer/features/complete/new-chat-chat-as-or-autonomous.md
 *
 * @module app/salon/[id]/components/AutonomousRoomComposerNotice
 */

import { useId, useState } from 'react'
import { primaryRoomVerb, ROOM_VERB_LABEL, type AutonomousRoomActionVerb } from '@/hooks/useAutonomousRoomAction'
import type { AutonomousRoomRow } from '@/lib/api/contract/responses/system'
// The words for a run state moved to `lib/ui/salon/room-run-state.ts`, which the Angular Salon shares (5.0 port).
import { STATE_LABEL, describeRunStateMessage } from '@/lib/ui/salon/room-run-state'

export { describeRunStateMessage }

export interface AutonomousRoomComposerNoticeProps {
  runState: AutonomousRoomRow['runState']
  runStateMessage?: string | null
  /** A run action is in flight: the run buttons wait for it. */
  runBusy?: boolean
  onRunAction: (verb: AutonomousRoomActionVerb) => void | Promise<void>
  /** The room's present AI seats, any of which the operator may take over. */
  llmSeats: ReadonlyArray<{ id: string; name: string }>
  onTakeOver: (participantId: string) => void | Promise<void>
  onInform: () => void
  onInsertAnnouncement: () => void
  onGenerateImage: () => void
  onEditRoom: () => void
  /** Something in this view is generating; actions that post wait for it. */
  disabled?: boolean
}

export function AutonomousRoomComposerNotice({
  runState,
  runStateMessage,
  runBusy,
  onRunAction,
  llmSeats,
  onTakeOver,
  onInform,
  onInsertAnnouncement,
  onGenerateImage,
  onEditRoom,
  disabled,
}: AutonomousRoomComposerNoticeProps) {
  const id = useId()
  const [seatId, setSeatId] = useState('')
  const chosen = seatId || llmSeats[0]?.id || ''
  const state = runState ?? 'idle'
  const verb = primaryRoomVerb(state)
  const statusLine = describeRunStateMessage(runStateMessage)

  return (
    <div className="qt-chat-composer" data-testid="autonomous-room-composer-notice">
      <div className="qt-chat-composer-content">
        <div role="note" className="rounded-lg border qt-border-default qt-bg-card p-4 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <p className="qt-label">An autonomous room — the company converses without you</p>
            <span className="qt-badge text-xs" data-testid="autonomous-room-run-state">
              {STATE_LABEL[state]}
            </span>
          </div>
          <p className="qt-body-sm qt-text-secondary">
            Nobody here waits upon your word, so there is no pen at your elbow. You may start or
            halt the proceedings, leave the cast a note, or step onto the stage yourself, though
            the room is then an ordinary chat for good.
          </p>
          {statusLine && (
            <p className="qt-body-sm qt-text-muted italic">{statusLine}</p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => verb && void onRunAction(verb)}
              disabled={runBusy || !verb}
              className="qt-button qt-button-primary qt-button-sm"
            >
              {ROOM_VERB_LABEL[verb ?? 'start']}
            </button>
            <button
              type="button"
              onClick={() => void onRunAction('stop')}
              disabled={runBusy || state === 'stopped'}
              className="qt-button qt-button-secondary qt-button-sm"
            >
              Stop
            </button>
            <button type="button" onClick={onEditRoom} className="qt-button qt-button-secondary qt-button-sm">
              Edit Enclave
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onInform}
              disabled={disabled}
              className="qt-button qt-button-secondary qt-button-sm"
            >
              Inform the cast
            </button>
            <button
              type="button"
              onClick={onInsertAnnouncement}
              disabled={disabled}
              className="qt-button qt-button-secondary qt-button-sm"
            >
              Insert announcement
            </button>
            <button
              type="button"
              onClick={onGenerateImage}
              disabled={disabled}
              className="qt-button qt-button-secondary qt-button-sm"
            >
              Generate image
            </button>
          </div>
          {llmSeats.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor={`${id}-seat`} className="sr-only">
                Character to take over
              </label>
              <select
                id={`${id}-seat`}
                value={chosen}
                onChange={(e) => setSeatId(e.target.value)}
                disabled={disabled}
                className="qt-select w-auto"
              >
                {llmSeats.map((seat) => (
                  <option key={seat.id} value={seat.id}>
                    {seat.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => chosen && void onTakeOver(chosen)}
                disabled={disabled || !chosen}
                className="qt-button qt-button-secondary qt-button-sm"
              >
                Take over a character
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
