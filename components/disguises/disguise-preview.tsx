'use client'

/**
 * A disguise drawn for the operator: its portrait (or the mask placeholder,
 * when it has none yet) and a preview of what the room will meet — name,
 * aliases, pronouns, age, the three texts, the outfit it comes with, and the
 * letters waiting for it. Shared by the Salon's change-of-face dialog and the
 * "Arrives as" rows.
 *
 * @module components/disguises/disguise-preview
 */

import { Icon } from '@/components/ui/icon'
import { wardrobeImageThumbnailUrl } from '@/lib/wardrobe/item-images-client'
import type { Pronouns } from '@/lib/schemas/character.types'
import type { DisguiseRecord } from '@/lib/schemas/disguise.types'

/** The thumbnail URL of a disguise's current portrait, or null. */
export function disguisePortraitUrl(imageFileId: string | null | undefined): string | null {
  return imageFileId ? wardrobeImageThumbnailUrl(imageFileId) : null
}

export interface DisguisePortraitProps {
  url: string | null | undefined
  /** Width in pixels (and height, unless `height` is given). */
  size: number
  height?: number
  name: string
  /** The placeholder's test id. */
  testId?: string
}

/**
 * A portrait, or the mask placeholder when there is none. The mask scales with
 * the box (`.qt-disguise-placeholder`), so every size draws it one way.
 */
export function DisguisePortrait({ url, size, height = size, name, testId = 'disguise-placeholder' }: Readonly<DisguisePortraitProps>) {
  if (url) {
    return (
      <img
        src={url}
        alt={`Portrait of ${name}`}
        width={size}
        height={height}
        loading="lazy"
        className="qt-disguise-portrait"
        style={{ width: size, height }}
      />
    )
  }
  return (
    <span
      role="img"
      aria-label={`${name}: no portrait yet`}
      className="qt-disguise-placeholder"
      style={{ width: size, height }}
      data-testid={testId}
    >
      <Icon name="mask" />
    </span>
  )
}

/** "she/her/her". */
export function pronounsLabel(pronouns: Pronouns | null | undefined): string | null {
  return pronouns ? `${pronouns.subject}/${pronouns.object}/${pronouns.possessive}` : null
}

type PreviewSource = Pick<
  DisguiseRecord,
  'name' | 'aliases' | 'pronouns' | 'age' | 'identity' | 'description' | 'physicalDescription' | 'outfit' | 'imageFileId'
>

interface DisguisePreviewProps {
  disguise: PreviewSource
  /** Letters waiting for it; null while unread or unknown. */
  heldLetters?: number | null
  /** Characters elsewhere in the instance who answer to its name (an impostor). */
  impostorOf?: readonly string[]
  /** Someone in the room already answers to its name: it would be refused. */
  nameInRoom?: string | null
}

export function DisguisePreview({ disguise, heldLetters = null, impostorOf = [], nameInRoom = null }: Readonly<DisguisePreviewProps>) {
  const facts = [
    pronounsLabel(disguise.pronouns),
    disguise.age != null ? `age ${disguise.age}` : null,
  ].filter((f): f is string => !!f)
  const texts: Array<[string, string | null]> = [
    ['Identity', disguise.identity],
    ['Description', disguise.description],
    ['Physical description', disguise.physicalDescription],
  ]
  return (
    <div className="qt-disguise-preview" data-testid="disguise-preview">
      <div className="qt-disguise-preview-head">
        <DisguisePortrait url={disguisePortraitUrl(disguise.imageFileId)} size={72} name={disguise.name} />
        <div className="min-w-0">
          <div className="qt-disguise-name">{disguise.name}</div>
          {disguise.aliases.length > 0 && (
            <div className="qt-disguise-preview-facts">Also known as {disguise.aliases.join(', ')}</div>
          )}
          {facts.length > 0 && <div className="qt-disguise-preview-facts">{facts.join(' · ')}</div>}
          {heldLetters != null && heldLetters > 0 && (
            <div className="qt-disguise-preview-facts">
              <Icon name="mail" className="w-3 h-3 inline-block mr-1" />
              {heldLetters === 1 ? 'One letter is waiting for them' : `${heldLetters} letters are waiting for them`}
            </div>
          )}
        </div>
      </div>
      {nameInRoom && (
        <div className="qt-alert qt-alert-error text-xs" role="alert">
          {nameInRoom} is already in the room under that name; the Host will not allow two of them.
        </div>
      )}
      {!nameInRoom && impostorOf.length > 0 && (
        <div className="qt-alert qt-alert-warning text-xs">
          An impostor! {impostorOf.join(', ')} goes by this name elsewhere, and the room will take the wearer for them.
        </div>
      )}
      {texts.map(([label, text]) =>
        text ? (
          <div key={label}>
            <div className="qt-label">{label}</div>
            <div className="qt-disguise-preview-text">{text}</div>
          </div>
        ) : null,
      )}
      {disguise.outfit.length > 0 && (
        <div>
          <div className="qt-label">Comes dressed in</div>
          <div className="qt-disguise-preview-text">{disguise.outfit.join(', ')}</div>
        </div>
      )}
    </div>
  )
}
