'use client'

/**
 * Avatar Component
 *
 * A unified avatar display component used across the application.
 * Supports:
 * - Size variants (xs, sm, md, lg, xl, or custom dimensions)
 * - Style variants (circular, rectangular with 4:5 aspect ratio)
 * - Image display with fallback to initial letter (also used when the
 *   surrounding subtree hides images — see images-hidden-context)
 * - Optional name and title display below
 * - Active state ring indicator
 * - Queue position badge overlay
 */

import { useAvatarDisplay } from '@/hooks/useAvatarDisplay'
import { useImagesHidden } from '@/components/quick-hide/images-hidden-context'

// The size presets, the source shapes and `getAvatarSrc` live in `lib/ui/avatar.ts`,
// which the Angular port shares (5.0 port).
import { SIZE_CONFIGS, getAvatarSrc, type AvatarImageSource, type AvatarSize, type AvatarStyle } from '@/lib/ui/avatar'

export { getAvatarSrc }
export type { AvatarImageSource, AvatarSize, AvatarStyle }

export interface AvatarProps {
  /** Name of the entity (used for fallback initial and alt text) */
  name: string
  /** Optional title/subtitle */
  title?: string | null
  /** Image source - can be a direct URL string or an object with defaultImage/avatarUrl */
  src?: string | AvatarImageSource | null
  /** Size preset or 'chat' for the large chat message avatar */
  size?: AvatarSize
  /** Custom width in pixels (overrides size preset) */
  customWidth?: number
  /** Custom height in pixels (overrides size preset) */
  customHeight?: number
  /** Override the global avatar style setting */
  styleOverride?: AvatarStyle
  /** Show ring indicator (e.g., for current turn) */
  isActive?: boolean
  /** Queue position badge (0 or undefined = no badge) */
  queuePosition?: number
  /** Show name below avatar */
  showName?: boolean
  /** Show title below name */
  showTitle?: boolean
  /** Additional CSS classes for the wrapper */
  className?: string
  /** Click handler */
  onClick?: () => void
  /**
   * Click handler for the picture alone (not the name and title beneath it),
   * e.g. to open it full size. Ignored when there is no picture to show, and
   * when `onClick` already makes the whole avatar a button.
   */
  onImageClick?: (src: string) => void
}

export function Avatar({
  name,
  title,
  src,
  size = 'md',
  customWidth,
  customHeight,
  styleOverride,
  isActive = false,
  queuePosition,
  showName = false,
  showTitle = false,
  className = '',
  onClick,
  onImageClick,
}: AvatarProps) {
  const { style: globalStyle } = useAvatarDisplay()
  const imagesHidden = useImagesHidden()
  const style = styleOverride ?? globalStyle

  // Get dimensions
  const sizeConfig = SIZE_CONFIGS[size]
  const width = customWidth ?? sizeConfig.width
  const baseHeight = customHeight ?? sizeConfig.height

  // For rectangular style, apply 4:5 aspect ratio unless custom dimensions provided
  const height = style === 'RECTANGULAR' && !customHeight
    ? Math.round(width * 1.25)
    : baseHeight

  // For circular style, ensure equal width/height unless custom provided
  const finalHeight = style === 'CIRCULAR' && !customHeight && !customWidth
    ? width
    : height

  const avatarSrc = imagesHidden ? null : getAvatarSrc(src)
  const initial = name.charAt(0).toUpperCase()

  // Build wrapper classes
  const wrapperClasses = [
    'relative flex-shrink-0',
    className,
  ].filter(Boolean).join(' ')

  // Build image container classes
  const containerClasses = [
    'qt-avatar-image overflow-hidden qt-bg-muted flex items-center justify-center',
    style === 'CIRCULAR' ? 'rounded-full' : '',
    isActive ? 'ring-2 qt-ring-brand ring-offset-1 ring-offset-card' : '',  /* ring-primary uses shadcn token */
  ].filter(Boolean).join(' ')

  const containerStyle: React.CSSProperties = {
    width: `${width}px`,
    height: `${finalHeight}px`,
    borderRadius: style === 'RECTANGULAR' ? 'var(--radius-md)' : undefined,
  }

  const avatarElement = (
    <div className={containerClasses} style={containerStyle}>
      {avatarSrc ? (
         
        <img
          src={avatarSrc}
          alt={name}
          className="w-full h-full object-cover"
        />
      ) : (
        <span className={`font-bold qt-text-secondary ${sizeConfig.textSize}`}>
          {initial}
        </span>
      )}
    </div>
  )

  const pictureElement = avatarSrc && onImageClick && !onClick ? (
    <button
      type="button"
      onClick={() => onImageClick(avatarSrc)}
      className="block cursor-zoom-in"
      aria-label={`View ${name}'s picture full size`}
    >
      {avatarElement}
    </button>
  ) : avatarElement

  // Queue position badge
  const badgeElement = queuePosition && queuePosition > 0 ? (
    <div className="absolute -top-2 -right-2 w-6 h-6 rounded-full qt-bg-info/20 qt-text-info qt-text-xs font-bold flex items-center justify-center qt-shadow-md z-10">
      {queuePosition}
    </div>
  ) : null

  // Name and title display
  const nameElement = (showName || showTitle) ? (
    <div className="qt-avatar-labels text-center mt-1">
      {showName && (
        <div className="qt-avatar-name text-sm font-semibold qt-text line-clamp-2">
          {name}
        </div>
      )}
      {showTitle && title && (
        <div className="qt-avatar-title qt-text-xs italic line-clamp-2">
          {title}
        </div>
      )}
    </div>
  ) : null

  // If clickable, wrap in button
  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        className={wrapperClasses}
      >
        {badgeElement}
        {avatarElement}
        {nameElement}
      </button>
    )
  }

  return (
    <div className={wrapperClasses}>
      {badgeElement}
      {pictureElement}
      {nameElement}
    </div>
  )
}

export default Avatar
