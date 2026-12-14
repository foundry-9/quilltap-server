'use client'

/**
 * Drawn in place of the composer in an ordinary chat where the operator plays
 * nobody — a chat from before every chat needed a seat, or one whose last
 * seat was given up. The server refuses an operator post there
 * (`OPERATOR_SEAT_REQUIRED`, `lib/api/operator-seat.ts`); this offers the two
 * ways to take a seat: take over one of the AI's characters, or add a
 * character the operator plays. The chat still reads, scrolls, exports and
 * continues elsewhere as before.
 *
 * Design of record: docs/developer/features/complete/new-chat-chat-as-or-autonomous.md
 *
 * @module app/salon/[id]/components/SeatlessComposerNotice
 */

import { useId, useState } from 'react'

export interface SeatlessComposerNoticeProps {
  /** The chat's present AI seats, any of which the operator may take over. */
  llmSeats: ReadonlyArray<{ id: string; name: string }>
  onTakeOver: (participantId: string) => void | Promise<void>
  /** Opens the Add Character dialog with the operator's control chosen. */
  onAddCharacter: () => void
  disabled?: boolean
}

export function SeatlessComposerNotice({ llmSeats, onTakeOver, onAddCharacter, disabled }: SeatlessComposerNoticeProps) {
  const id = useId()
  const [seatId, setSeatId] = useState('')
  const chosen = seatId || llmSeats[0]?.id || ''

  return (
    <div className="qt-chat-composer" data-testid="seatless-composer-notice">
      <div className="qt-chat-composer-content">
        <div role="note" className="rounded-lg border qt-border-default qt-bg-card p-4 space-y-3">
          <p className="qt-label">You have not taken a seat at this table</p>
          <p className="qt-body-sm qt-text-secondary">
            The company carries on in your absence, but nothing may be written in your hand until
            you play somebody here. Take over one of the present company, or bring in a character
            of your own.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {llmSeats.length > 0 && (
              <>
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
                  className="qt-button qt-button-primary qt-button-sm"
                >
                  Take over a character
                </button>
              </>
            )}
            <button
              type="button"
              onClick={onAddCharacter}
              disabled={disabled}
              className="qt-button qt-button-secondary qt-button-sm"
            >
              Add a character you play
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
