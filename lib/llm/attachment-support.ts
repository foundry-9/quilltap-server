/**
 * LLM Provider Attachment Support — the client-safe half
 *
 * Which attachments a provider's plugin can send is a plugin fact
 * (`attachmentSupport` on its text part). Server code reads it from the
 * provider catalogue (`providerAttachmentSupport` / `providerAttachmentMimeTypes`
 * in `lib/plugins/provider-catalogue.ts`); client code reads the same field
 * from the `GET /api/v1/providers` payload. This module holds only the pure
 * helpers both sides share: turning a declaration into MIME types, sorting
 * MIME types into categories and describing them in words.
 */

import type { AttachmentSupport } from '@quilltap/plugin-sdk'

/**
 * MIME type categories for file validation
 */
export const MIME_TYPE_CATEGORIES = {
  images: [
    'image/jpeg',
    'image/png',
    'image/gif',
    'image/webp',
  ],
  documents: [
    'application/pdf',
  ],
  text: [
    'text/plain',
    'text/markdown',
    'text/csv',
  ],
} as const

/** The image MIME types a profile that reads images is sent. */
const PROFILE_IMAGE_MIME_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp']

/**
 * The MIME types an attachment declaration lets the plugin send: its
 * `supportedMimeTypes` when it supports attachments at all, else none.
 */
export function attachmentMimeTypes(support: AttachmentSupport | null | undefined): string[] {
  return support?.supportsAttachments ? [...(support.supportedMimeTypes ?? [])] : []
}

/**
 * Whether a plugin that declares this can put pictures on the wire: it supports
 * attachments, with at least one `image/*` type among them. No declaration (a
 * provider no installed plugin answers to) counts as yes, so a vision plugin
 * isn't crippled by our ignorance of it.
 */
export function declarationSendsImages(support: AttachmentSupport | null | undefined): boolean {
  return !support || attachmentMimeTypes(support).some(type => type.startsWith('image/'))
}

/**
 * MIME types sorted into the categories the UI names.
 */
export function categorizeMimeTypes(mimeTypes: readonly string[]): {
  images: string[]
  documents: string[]
  text: string[]
  all: string[]
} {
  return {
    images: mimeTypes.filter(type => type.startsWith('image/')),
    documents: mimeTypes.filter(type => type === 'application/pdf'),
    text: mimeTypes.filter(type => type.startsWith('text/')),
    all: [...mimeTypes],
  }
}

/**
 * A user-friendly description of a set of MIME types
 * ("Images (JPEG, PNG), PDF documents, Text files (TXT)").
 */
export function describeMimeTypes(mimeTypes: readonly string[]): string {
  const fileTypes = categorizeMimeTypes(mimeTypes)

  if (fileTypes.all.length === 0) {
    return 'No file attachments supported'
  }

  const parts: string[] = []

  if (fileTypes.images.length > 0) {
    const imageFormats = fileTypes.images.map(type => type.replace('image/', '').toUpperCase())
    parts.push(`Images (${imageFormats.join(', ')})`)
  }

  if (fileTypes.documents.length > 0) {
    parts.push('PDF documents')
  }

  if (fileTypes.text.length > 0) {
    const textFormats = fileTypes.text.map(type => {
      const format = type.replace('text/', '')
      return format === 'plain' ? 'TXT' : format.toUpperCase()
    })
    parts.push(`Text files (${textFormats.join(', ')})`)
  }

  return parts.join(', ')
}

/**
 * The MIME types a connection profile may be sent: images from the profile's
 * own `supportsImageUpload` flag (the model question), everything else from
 * its provider's declaration (`providerMimeTypes`).
 */
export function profileMimeTypes(
  supportsImageUpload: boolean | null | undefined,
  providerMimeTypes: readonly string[]
): string[] {
  const nonImageTypes = providerMimeTypes.filter((type) => !type.startsWith('image/'))
  const imageTypes = supportsImageUpload ? PROFILE_IMAGE_MIME_TYPES : []
  return [...imageTypes, ...nonImageTypes]
}

/**
 * The connection editor's "Non-image attachments" line (#621): the provider's
 * declared types less its images — whether a profile sends images is its own
 * checkbox — or "None" when nothing else is declared.
 */
export function describeNonImageAttachments(providerMimeTypes: readonly string[]): string {
  const nonImageTypes = profileMimeTypes(false, providerMimeTypes)
  return nonImageTypes.length > 0 ? describeMimeTypes(nonImageTypes) : 'None'
}

/**
 * Whether a connection profile can be sent an attachment of this MIME type:
 * an image when its own `supportsImageUpload` flag is set, anything else when
 * its provider's declaration lists it (`providerMimeTypes`).
 */
export function profileAcceptsMimeType(
  profile: { supportsImageUpload?: boolean | null },
  mimeType: string,
  providerMimeTypes: readonly string[]
): boolean {
  if (mimeType.startsWith('image/')) return profile.supportsImageUpload === true
  return providerMimeTypes.includes(mimeType)
}

/**
 * Human-readable attachment support for a connection profile, accounting for
 * its image-upload flag as well as its provider's declaration.
 */
export function describeProfileAttachmentSupport(
  supportsImageUpload: boolean | null | undefined,
  providerMimeTypes: readonly string[]
): string {
  return describeMimeTypes(profileMimeTypes(supportsImageUpload, providerMimeTypes))
}

/**
 * Get file extension for a MIME type
 *
 * @param mimeType The MIME type
 * @returns Common file extension (with dot) or null if unknown
 */
export function getFileExtensionForMimeType(mimeType: string): string | null {
  const extensionMap: Record<string, string> = {
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/gif': '.gif',
    'image/webp': '.webp',
    'application/pdf': '.pdf',
    'text/plain': '.txt',
    'text/markdown': '.md',
    'text/csv': '.csv',
  }

  return extensionMap[mimeType] || null
}
