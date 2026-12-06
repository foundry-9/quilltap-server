/**
 * Shared types for the MessageRow subcomponents.
 */

export interface MessageAvatarInfo {
  name: string
  /** The character behind the avatar, when there is one — keys what they carry. */
  characterId?: string | null
  title: string | null | undefined
  avatarUrl?: string | null
  defaultImage?: { id: string; filepath: string; url?: string } | null | undefined
  /** The face in force is a disguise's mask placeholder: draw the mask, not the character. */
  placeholder?: boolean
  /** The line was spoken in disguise: the operator sees a mask glyph, "W, as P". */
  disguise?: { name: string; wearerName: string } | null
}
