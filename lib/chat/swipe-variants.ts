/**
 * Which variant of a swipe group is the line the story kept.
 *
 * A regenerate appends a variant to the line's swipe group and leaves the
 * others stored beside it. The server keeps no record of which variant the
 * operator is looking at (that is the Salon's client state), and the Salon
 * shows the newest one by default, so the server reads the newest — highest
 * `swipeIndex`, later in stored order on a tie — as the line that stands, also
 * while the operator is looking at an older one.
 *
 * This is the one place that is decided. The turn's prompt, the summary fold,
 * the memory passes and the Scriptorium render all read a chat through it; a
 * new reader that hands a chat to a model does too.
 *
 * Pure and client-safe.
 *
 * @module lib/chat/swipe-variants
 */

interface SwipeVariant {
  id?: string
  swipeGroupId?: string | null
  swipeIndex?: number | null
}

/** The newest variant of every swipe group in `messages`, by group. */
function liveSwipeVariants<T extends SwipeVariant>(messages: readonly T[]): Map<string, T> {
  const live = new Map<string, T>()
  for (const m of messages) {
    if (!m.swipeGroupId) continue
    const current = live.get(m.swipeGroupId)
    if (!current || (m.swipeIndex ?? 0) >= (current.swipeIndex ?? 0)) live.set(m.swipeGroupId, m)
  }
  return live
}

/**
 * The newest variant's id for every swipe group in `messages`.
 */
export function liveSwipeVariantIds<T extends SwipeVariant & { id: string }>(messages: readonly T[]): Map<string, string> {
  return new Map([...liveSwipeVariants(messages)].map(([group, m]) => [group, m.id]))
}

/**
 * `messages` without the swipe variants a later regenerate replaced, order kept.
 * A message outside any swipe group is always kept.
 */
export function withoutSupersededSwipes<T extends SwipeVariant>(messages: readonly T[]): T[] {
  const live = liveSwipeVariants(messages)
  if (live.size === 0) return [...messages]
  return messages.filter(m => !m.swipeGroupId || live.get(m.swipeGroupId) === m)
}
