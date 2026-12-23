/**
 * What a person is told before a seat taken in an autonomous room makes the
 * room an ordinary chat for good (#671). Client-only and pure.
 *
 * @module lib/ui/salon/room-conversion
 */

/** What the operator is told before they take `characterName`'s seat in a room. */
export function roomConversionWarning(characterName: string): string {
  return (
    `Taking ${characterName} makes this room an ordinary chat, permanently. Its schedule and budgets ` +
    'are cleared, and a run in progress stops (a line already being written is let finish). To have a room that runs on its own again, ' +
    'use Continue Elsewhere and start a new autonomous room from this one.'
  )
}
