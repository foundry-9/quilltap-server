'use client'

/**
 * The New Chat dialog's mode card, directly below **Select Characters**: the
 * operator either chats as one or more of the selected characters (a tick
 * beside each one they play) or makes the chat an autonomous room and plays
 * nobody. Never both, never neither.
 *
 * The mode is the hook's `autonomousEnabled`; a tick is a played seat
 * (`setSeatPlayed`). Everything comes from {@link useNewChatForm}.
 *
 * Design of record: docs/developer/features/complete/new-chat-chat-as-or-autonomous.md
 *
 * @module components/new-chat/ChatModeCard
 */

import { useId } from 'react'
import Link from 'next/link'
import { useNewChatForm } from './NewChatFormContext'

export function ChatModeCard() {
  const { selectedCharacters, state, setAutonomousEnabled, setSeatPlayed, creating } = useNewChatForm()
  const id = useId()
  const isAutonomous = state.autonomous.enabled
  const groupName = `${id}-mode`

  return (
    <fieldset className="new-chat-mode-card rounded-xl border qt-border-default qt-bg-card p-6" data-testid="new-chat-mode-card">
      <legend className="sr-only">Your part in this chat</legend>
      <h2 className="mb-4 qt-section-title" aria-hidden="true">Your Part in the Proceedings</h2>

      <div className="space-y-4">
        <div>
          <label className="flex items-start gap-3 cursor-pointer">
            <input
              type="radio"
              name={groupName}
              value="chat-as"
              checked={!isAutonomous}
              onChange={() => setAutonomousEnabled(false)}
              disabled={creating}
              className="qt-radio mt-1"
            />
            <span>
              <span className="font-medium qt-text">Chat as…</span>
              <span className="block qt-text-xs qt-text-muted mt-1">
                Tick the characters you mean to play. The rest are voiced by the AI.
              </span>
            </span>
          </label>
          {!isAutonomous && (
            <div className="mt-3 ml-7 space-y-2" role="group" aria-label="Characters you play">
              {selectedCharacters.length === 0 ? (
                <p className="qt-text-xs qt-text-muted" data-testid="new-chat-mode-empty-cast">
                  Choose your company above, then tick whoever you intend to play.
                </p>
              ) : (
                selectedCharacters.map((sc) => (
                  <label key={sc.character.id} className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={sc.controlledBy === 'user'}
                      onChange={(e) => setSeatPlayed(sc.character.id, e.target.checked)}
                      disabled={creating}
                      className="qt-checkbox"
                    />
                    <span className="qt-text-small">{sc.character.name}</span>
                  </label>
                ))
              )}
            </div>
          )}
        </div>

        <div>
          <label className="flex items-start gap-3 cursor-pointer">
            <input
              type="radio"
              name={groupName}
              value="autonomous"
              checked={isAutonomous}
              onChange={() => setAutonomousEnabled(true)}
              disabled={creating}
              className="qt-radio mt-1"
            />
            <span>
              <span className="font-medium qt-text">Autonomous room</span>
              <span className="block qt-text-xs qt-text-muted mt-1">
                The cast carries on without you, on a schedule or when you start them, and pauses for
                nobody.{' '}
                <Link href="/help/autonomous-rooms" className="underline hover:no-underline qt-text-primary">
                  Learn more
                </Link>
                .
              </span>
            </span>
          </label>
        </div>
      </div>
    </fieldset>
  )
}
