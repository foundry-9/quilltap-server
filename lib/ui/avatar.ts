/**
 * The avatar's framework-free parts: its size presets, the shapes a picture
 * source may take, and the one reading of a source into a URL. Used by
 * `web/src/app/ui/avatar.ts` and `avatar-stack.ts`.
 *
 * @module lib/ui/avatar
 */

export type AvatarSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl' | 'chat'
export type AvatarStyle = 'CIRCULAR' | 'RECTANGULAR'

export interface AvatarImageSource {
  defaultImage?: {
    id?: string
    filepath: string
    url?: string | null
  } | null
  avatarUrl?: string | null
}

// Size configurations in pixels
export const SIZE_CONFIGS: Record<AvatarSize, { width: number; height: number; textSize: string }> = {
  xs: { width: 32, height: 32, textSize: 'text-xs' },
  sm: { width: 40, height: 40, textSize: 'text-sm' },
  md: { width: 48, height: 60, textSize: 'text-lg' },
  lg: { width: 80, height: 100, textSize: 'text-3xl' },
  xl: { width: 128, height: 160, textSize: 'text-5xl' },
  chat: { width: 120, height: 150, textSize: 'text-4xl' },
}

/** A path rooted at the site; an address that carries its own scheme, as it stands. */
function rooted(path: string): string {
  return /^(?:\/|[a-z][a-z\d+.-]*:\/\/|data:|blob:)/i.test(path) ? path : `/${path}`
}

/**
 * Extract the actual image URL from various source formats
 */
export function getAvatarSrc(src: string | AvatarImageSource | null | undefined): string | null {
  if (!src) return null

  // Direct URL string
  if (typeof src === 'string') {
    return rooted(src)
  }

  // Object with defaultImage or avatarUrl
  if (src.defaultImage) {
    return rooted(src.defaultImage.url || src.defaultImage.filepath)
  }

  if (src.avatarUrl) {
    return src.avatarUrl
  }

  return null
}

export interface AvatarStackEntity {
  id: string
  name: string
  defaultImage?: {
    id?: string
    filepath: string
    url?: string | null
  } | null
  avatarUrl?: string | null
}

export type AvatarStackSize = 'sm' | 'md' | 'lg'

// Size configurations of the stack
export const STACK_SIZE_CONFIGS = {
  sm: {
    singleWidth: 48,
    stackWidth: 32,
    height: 60,
    circularHeight: 48,
    overlapOffset: -8,
    textSize: 'text-sm',
    stackTextSize: 'text-xs',
  },
  md: {
    singleWidth: 64,
    stackWidth: 40,
    height: 80,
    circularHeight: 64,
    overlapOffset: -10,
    textSize: 'text-lg',
    stackTextSize: 'text-sm',
  },
  lg: {
    singleWidth: 80,
    stackWidth: 48,
    height: 100,
    circularHeight: 80,
    overlapOffset: -12,
    textSize: 'text-2xl',
    stackTextSize: 'text-base',
  },
}
