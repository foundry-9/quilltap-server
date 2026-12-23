/**
 * What the profile editor's frame draws differently per kind, and what a
 * passed probe says. Pure; shared by the React shell
 * (`components/profiles/ProfileEditorShell.tsx`) and the Angular one (5.0
 * port).
 *
 * @module lib/ui/profiles/editor-frame
 */

import type { ProfileKind } from '@/lib/profiles/kinds'
import type { ProviderProbeResponse } from '@/lib/ui/provider-models'

/** How wide each kind's editor is drawn (the connection editor has the most to show). */
export const EDITOR_WIDTH: Record<ProfileKind, '2xl' | '3xl' | undefined> = {
  connection: '3xl',
  image: '2xl',
  embedding: undefined,
}

/**
 * Whether the name and provider (and the key and address) sit side by side,
 * as the connection editor has always drawn them; the image and embedding
 * editors stack them, at every width.
 */
export const PAIRED_FIELDS: Record<ProfileKind, boolean> = {
  connection: true,
  image: false,
  embedding: false,
}

/** An example name, per kind. */
export const NAME_PLACEHOLDER: Record<ProfileKind, string> = {
  connection: 'e.g., My GPT-4 Profile',
  image: 'e.g., DALL-E 3 HD',
  embedding: 'My OpenAI Embeddings',
}

/** "Connection profile" → "Connection Profile", as the dialog's title has it. */
export function titleCase(label: string): string {
  return label.replace(/\b\w/g, (c) => c.toUpperCase())
}

/** What a passed probe says when the provider sent no sentence of its own. */
export function passedText(result: ProviderProbeResponse): string {
  if (result.message) return result.message
  if (result.dimensions) return `The provider answers the bell with ${result.dimensions}-dimension vectors.`
  return 'The provider answers the bell.'
}
