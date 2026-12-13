/**
 * The places `lookup_pictures` lists pictures from (#660). Pure, so the tool
 * definition can read it without loading the lookup.
 *
 * @module lib/research/picture-places
 */

/** A character's album, their Avatar Rolls, the operator's My Photos, one chat's pictures. */
export const PICTURE_PLACES = ['album', 'avatar-rolls', 'my-photos', 'chat'] as const

export type PicturePlace = (typeof PICTURE_PLACES)[number]
