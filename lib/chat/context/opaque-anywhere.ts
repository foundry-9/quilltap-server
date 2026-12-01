/**
 * The opaque-anywhere rule — which body of a Staff-authored message a model
 * reads.
 *
 * A chat is "opaque anywhere" when any seat a model plays (not the operator's
 * own, and not a removed one) belongs to a character without
 * `systemTransparency`. Every model that reads that chat then gets the
 * persona-free `opaqueContent` of a Staff message in place of `content`, so no
 * character hears the Staff by name when a companion cannot. A character whose
 * record cannot be read counts as opaque: better to hide Staff names from a
 * transparent companion than to leak them to an opaque one.
 *
 * One statement of the rule: the turn's context build
 * (`context-builder.service.ts`) and every other pass that shows a model the
 * conversation "as a seat reads it" (a researched custom-tool consult) ask
 * here. Pure.
 *
 * @module chat/context/opaque-anywhere
 */

/** The fields of a seat the rule reads. */
export interface OpaqueAnywhereSeat {
  characterId?: string | null
  controlledBy?: string | null
  status?: string | null
}

/**
 * True when any model-played, non-removed seat belongs to a character that is
 * not transparent — or whose record `characterOf` cannot supply.
 */
export function chatIsOpaqueAnywhere(
  participants: ReadonlyArray<OpaqueAnywhereSeat>,
  characterOf: (characterId: string) => { systemTransparency?: boolean | null } | null | undefined,
): boolean {
  return participants
    .filter((p) => p.controlledBy !== 'user' && p.status !== 'removed')
    .some((p) => {
      const character = p.characterId ? characterOf(p.characterId) : null
      return !character || character.systemTransparency !== true
    })
}

/**
 * The body of a message as a model in an opaque-anywhere chat reads it: the
 * persona-free rewrite of a Staff message when there is one, the content
 * otherwise. Participant-authored messages have no rewrite and read as written.
 */
export function modelFacingBody(
  m: { content?: string | null; opaqueContent?: string | null; systemSender?: string | null },
  opaqueAnywhere: boolean,
): string {
  if (m.systemSender && opaqueAnywhere) return m.opaqueContent ?? m.content ?? ''
  return m.content ?? ''
}
