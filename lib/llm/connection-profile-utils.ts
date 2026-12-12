/**
 * Connection Profile Utilities
 *
 * Helper functions for working with connection profiles,
 * including attachment support information.
 *
 * Image support is resolved from the profile's own `supportsImageUpload`
 * flag; non-image MIME types (PDF, text) come from the provider plugin's
 * declaration, read through the provider catalogue, since those vary little
 * within a provider. **Server-only:** the catalogue reads the plugin registry,
 * so no browser file may import this module. Browser code uses the pure
 * versions in `lib/llm/attachment-support.ts` (`profileAcceptsMimeType`,
 * `describeProfileAttachmentSupport`), handing them the provider's MIME types
 * from the `GET /api/v1/providers` payload, and the profile limits from
 * `lib/llm/profile-limits.ts`.
 */

import { ConnectionProfile } from '@/lib/schemas/types'
import { describeMimeTypes, profileAcceptsMimeType, profileMimeTypes } from './attachment-support'
import { providerAttachmentMimeTypes } from '@/lib/plugins/provider-catalogue'

// The profile limits are pure and client-safe; server readers keep importing
// them from here.
export {
  parseMaxImagesPerRequest,
  parseToolResultVerbatimTurns,
  resolveMaxImagesPerRequest,
  resolveToolResultVerbatimTurns,
} from './profile-limits'

/**
 * Effective supported MIME types for a profile.
 * Images come from the per-profile flag; non-image types come from the
 * provider plugin's attachment declaration.
 */
function getProfileSupportedMimeTypes(profile: ConnectionProfile): string[] {
  return profileMimeTypes(profile.supportsImageUpload, providerAttachmentMimeTypes(profile.provider))
}

/**
 * Human-readable description of attachment support for a profile, accounting
 * for the per-profile image-upload flag in addition to provider capabilities.
 */
export function getProfileAttachmentSupportDescription(profile: ConnectionProfile): string {
  return describeMimeTypes(getProfileSupportedMimeTypes(profile))
}

/**
 * Extended connection profile with attachment support information
 */
export interface ConnectionProfileWithAttachmentSupport extends ConnectionProfile {
  /**
   * MIME types supported for file attachments (empty array if none)
   */
  supportedMimeTypes: string[]

  /**
   * Whether this profile supports any file attachments
   */
  supportsFileAttachments: boolean

  /**
   * Categorized file type support
   */
  supportedFileTypes: {
    images: string[]
    documents: string[]
    text: string[]
    all: string[]
  }

  /**
   * Human-readable description of attachment support
   */
  attachmentSupportDescription: string
}

/**
 * Enrich a connection profile with attachment support information
 *
 * @param profile The connection profile
 * @returns Connection profile with attachment support metadata
 */
export function enrichConnectionProfileWithAttachmentSupport(
  profile: ConnectionProfile
): ConnectionProfileWithAttachmentSupport {
  const supportedMimeTypes = getProfileSupportedMimeTypes(profile)
  const supportedFileTypes = {
    images: supportedMimeTypes.filter((t) => t.startsWith('image/')),
    documents: supportedMimeTypes.filter((t) => t === 'application/pdf'),
    text: supportedMimeTypes.filter((t) => t.startsWith('text/')),
    all: supportedMimeTypes,
  }
  return {
    ...profile,
    supportedMimeTypes,
    supportsFileAttachments: supportedMimeTypes.length > 0,
    supportedFileTypes,
    attachmentSupportDescription: getProfileAttachmentSupportDescription(profile),
  }
}

/**
 * Enrich multiple connection profiles with attachment support information
 *
 * @param profiles Array of connection profiles
 * @returns Array of enriched connection profiles
 */
export function enrichConnectionProfiles(
  profiles: ConnectionProfile[]
): ConnectionProfileWithAttachmentSupport[] {
  return profiles.map(enrichConnectionProfileWithAttachmentSupport)
}

/**
 * Check if a connection profile supports a specific MIME type
 *
 * @param profile The connection profile
 * @param mimeType The MIME type to check
 * @returns true if the profile supports this MIME type
 */
export function profileSupportsMimeType(
  profile: ConnectionProfile,
  mimeType: string
): boolean {
  return profileAcceptsMimeType(profile, mimeType, providerAttachmentMimeTypes(profile.provider))
}

/**
 * Filter connection profiles that support file attachments
 *
 * @param profiles Array of connection profiles
 * @returns Array of profiles that support file attachments
 */
export function filterProfilesWithAttachmentSupport(
  profiles: ConnectionProfile[]
): ConnectionProfile[] {
  return profiles.filter(profile => getProfileSupportedMimeTypes(profile).length > 0)
}

/**
 * Filter connection profiles that support a specific MIME type
 *
 * @param profiles Array of connection profiles
 * @param mimeType The MIME type to filter by
 * @returns Array of profiles that support this MIME type
 */
export function filterProfilesBySupportedMimeType(
  profiles: ConnectionProfile[],
  mimeType: string
): ConnectionProfile[] {
  return profiles.filter(profile => profileSupportsMimeType(profile, mimeType))
}

/**
 * Get the best connection profile for a file based on MIME type
 * Prioritizes profiles marked as default, then by creation date
 *
 * @param profiles Array of connection profiles
 * @param mimeType The MIME type of the file
 * @returns Best matching profile or null if none support the file type
 */
export function getBestProfileForFile(
  profiles: ConnectionProfile[],
  mimeType: string
): ConnectionProfile | null {
  const supportingProfiles = filterProfilesBySupportedMimeType(profiles, mimeType)

  if (supportingProfiles.length === 0) {
    return null
  }

  // Prioritize default profile
  const defaultProfile = supportingProfiles.find(p => p.isDefault)
  if (defaultProfile) {
    return defaultProfile
  }

  // Return most recently created profile
  return supportingProfiles.sort((a, b) => {
    const dateA = new Date(a.createdAt).getTime()
    const dateB = new Date(b.createdAt).getTime()
    return dateB - dateA
  })[0]
}

/**
 * Group connection profiles by their attachment support capabilities
 *
 * @param profiles Array of connection profiles
 * @returns Object with profiles grouped by support type
 */
export function groupProfilesByAttachmentSupport(profiles: ConnectionProfile[]): {
  supportsImages: ConnectionProfile[]
  supportsDocuments: ConnectionProfile[]
  supportsText: ConnectionProfile[]
  supportsAny: ConnectionProfile[]
  supportsNone: ConnectionProfile[]
} {
  const supportsImages: ConnectionProfile[] = []
  const supportsDocuments: ConnectionProfile[] = []
  const supportsText: ConnectionProfile[] = []
  const supportsAny: ConnectionProfile[] = []
  const supportsNone: ConnectionProfile[] = []

  for (const profile of profiles) {
    const supportedMimeTypes = getProfileSupportedMimeTypes(profile)

    if (supportedMimeTypes.length === 0) {
      supportsNone.push(profile)
    } else {
      supportsAny.push(profile)

      if (supportedMimeTypes.some((t) => t.startsWith('image/'))) {
        supportsImages.push(profile)
      }
      if (supportedMimeTypes.some((t) => t === 'application/pdf')) {
        supportsDocuments.push(profile)
      }
      if (supportedMimeTypes.some((t) => t.startsWith('text/'))) {
        supportsText.push(profile)
      }
    }
  }

  return {
    supportsImages,
    supportsDocuments,
    supportsText,
    supportsAny,
    supportsNone,
  }
}
