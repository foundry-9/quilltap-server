/**
 * Where a console's attached picture goes when its model cannot read images
 * (#657): the shapes the server answers with and the composer reads. Types
 * and constants only — browser-safe. The server decides every value here
 * (`lib/services/console-engine/picture-gate.ts`); the browser never works
 * out the describer or its order.
 *
 * @module lib/console-engine/picture-consent
 */

/** A describer the picture would go to, as the composer names it. */
export interface PictureDescriber {
  /** The connection profile's id; echoed back on Send to confirm the name the user saw. */
  profileId: string
  /** Its name for the user: the profile's name and its provider's. */
  name: string
  /** True when it is on the same provider as the conversation's model (the composer then names no one). */
  sameProviderAsConversation: boolean
}

/**
 * What Send would do with a picture now.
 *
 *  - `sees`: the conversation's model reads pictures; the picture goes to it.
 *  - `described`: the model cannot; `describer` writes a description it gets instead.
 *  - `none`: no describer is left (none can read pictures, or every one has been tried).
 */
export type PictureRoute =
  | { kind: 'sees' }
  | { kind: 'described'; describer: PictureDescriber }
  | { kind: 'none' }

/** The route the composer showed when the user chose Send, echoed so the server can refuse a stale one. */
export type ExpectedPictureRoute =
  | { kind: 'sees' }
  | { kind: 'described'; profileId: string }
  | { kind: 'none' }

/** The `pictureRoute` field of a console Send. */
export interface PictureRouteRequest {
  /** Describers already tried on these pictures this time round (ids the server returned). */
  tried: string[]
  /** What the composer showed; absent means it showed nothing yet. */
  expected?: ExpectedPictureRoute
}

/** Error `code`: what the composer showed is no longer what Send would do; nothing was sent. */
export const PICTURE_ROUTE_CHANGED = 'PICTURE_ROUTE_CHANGED'
/** Error `code`: the describer could not describe the picture; nothing was sent. */
export const PICTURE_NOT_DESCRIBED = 'PICTURE_NOT_DESCRIBED'

/** The `details` of a refused Send: what to show and offer next. */
export interface PictureRefusal {
  reason: 'route-changed' | 'not-described'
  /** What a Send would do now. */
  route: PictureRoute
  /** The describers tried so far, to send back with the next Send. */
  tried: string[]
  /** The describer that just failed (`not-described` only). */
  failed?: { profileId: string; name: string }
}

/** True when an error body's `details` is a picture refusal. */
export function isPictureRefusal(value: unknown): value is PictureRefusal {
  if (!value || typeof value !== 'object') return false
  const v = value as Partial<PictureRefusal>
  return (v.reason === 'route-changed' || v.reason === 'not-described')
    && !!v.route && typeof v.route === 'object'
    && Array.isArray(v.tried)
}

/** The route as the composer echoes it on Send. */
export function expectedFromRoute(route: PictureRoute): ExpectedPictureRoute {
  return route.kind === 'described' ? { kind: 'described', profileId: route.describer.profileId } : { kind: route.kind }
}
