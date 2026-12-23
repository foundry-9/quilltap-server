/**
 * The question asked before a seat taken in an autonomous room makes the room
 * an ordinary chat for good (#671). Client-only and pure.
 *
 * @module lib/ui/salon/room-conversion
 */

/** What to ask before the operator takes `characterName`'s seat in a room. */
export function roomConversionQuestion(characterName: string) {
  return {
    body:
      `Taking ${characterName} makes this room an ordinary chat, permanently. Its schedule and budgets ` +
      'are cleared, and a run in progress stops (a line already being written is let finish). To have a room that runs on its own again, ' +
      'use Continue Elsewhere and start a new autonomous room from this one.',
    confirmLabel: 'Make it an ordinary chat',
    tone: 'danger',
  } as const
}
