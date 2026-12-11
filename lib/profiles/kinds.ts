/**
 * The three profile kinds and what each is called (refactor 4.17 profile
 * kernel, §5.1): a connection profile (a chat model), an image profile and an
 * embedding profile.
 *
 * Pure data, client-safe, and placed in the core layer by path rule
 * (`architecture/layers.json`) so the API contract's profile family
 * (`lib/api/contract/families/profiles.ts`) can read it. It imports nothing;
 * keep it that way.
 *
 * @module profiles/kinds
 */

export type ProfileKind = 'connection' | 'image' | 'embedding'

export const PROFILE_KINDS: readonly ProfileKind[] = ['connection', 'image', 'embedding']

/** What a profile kind is called, where it is served, and which provider capability it uses. */
export interface ProfileKindInfo<K extends ProfileKind = ProfileKind> {
  kind: K
  /** The kind in lower case, as sentences use it: "image profile". */
  noun: string
  /** The noun with its indefinite article: "an image profile". */
  withArticle: string
  /** The noun capitalised, as a 404 names it: "Image profile". */
  label: string
  /** The collection route; the item route is `${apiPath}/[id]`. */
  apiPath: `/api/v1/${K}-profiles`
  /** The `queryKeys` namespace the client lists this kind under. */
  queryKeysNamespace: 'connectionProfiles' | 'imageProfiles' | 'embeddingProfiles'
  /** The provider-catalogue capability a profile of this kind uses. */
  capability: 'chat' | 'image' | 'embedding'
}

export const PROFILE_KIND_INFO: { readonly [K in ProfileKind]: ProfileKindInfo<K> } = {
  connection: {
    kind: 'connection',
    noun: 'connection profile',
    withArticle: 'a connection profile',
    label: 'Connection profile',
    apiPath: '/api/v1/connection-profiles',
    queryKeysNamespace: 'connectionProfiles',
    capability: 'chat',
  },
  image: {
    kind: 'image',
    noun: 'image profile',
    withArticle: 'an image profile',
    label: 'Image profile',
    apiPath: '/api/v1/image-profiles',
    queryKeysNamespace: 'imageProfiles',
    capability: 'image',
  },
  embedding: {
    kind: 'embedding',
    noun: 'embedding profile',
    withArticle: 'an embedding profile',
    label: 'Embedding profile',
    apiPath: '/api/v1/embedding-profiles',
    queryKeysNamespace: 'embeddingProfiles',
    capability: 'embedding',
  },
}
