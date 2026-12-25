/**
 * What the three profile kinds' routes answer (refactor 4.17 profile kernel,
 * §5.4; API contract §5.9). The route factory
 * (`lib/profiles/routes/profile-route-factory.ts`) builds its bodies as these
 * types; the shapes differ by kind on purpose and none changed with the
 * factory:
 *
 * | Response | Connection | Image | Embedding |
 * |---|---|---|---|
 * | List | `{ profiles, count }` | same (+ `matchingTags`, `matchingTagCount` with `sortByCharacter`) | same (+ `vocabularyStats`, `embeddingStats` per row) |
 * | Create (201), item GET, PUT | `{ profile }` | flat profile + `apiKey` | flat profile + `apiKey`; PUT adds `reembeddingTriggered` |
 * | DELETE | `{ success: true }` | `{ message }` | `{ message }` |
 *
 * A created profile carries its key and its stored tag ids; a listed, fetched
 * or updated one carries its key and its tags resolved. The registry's
 * `response` names arrive with the API contract's Phase 8, which points each
 * operation at its type here.
 *
 * Data layer: types only, over the entities in `lib/schemas/`.
 */

import type { ApiKey, ConnectionProfile, EmbeddingProfile, ImageProfile, Tag } from '@/lib/schemas/types';

/** The parts of a stored key a profile answer shows: never the key itself. */
export type ProfileKeySummary = Pick<ApiKey, 'id' | 'label' | 'provider' | 'isActive'>;

/** One of a profile's tags, resolved. */
export interface ProfileTagEntry {
  tagId: string;
  tag: Tag;
}

/** A profile as a list, a fetch or an update answers it: its key and its tags resolved. */
export type ProfileRow<P> = Omit<P, 'tags'> & { apiKey: ProfileKeySummary | null; tags: ProfileTagEntry[] };

/** A profile as a create answers it: its key resolved, its tags as stored. */
export type CreatedProfile<P> = P & { apiKey: ProfileKeySummary | null };

/** Every kind's list. */
export interface ProfileListResponse<Row = unknown> {
  profiles: Row[];
  count: number;
}

// Connection profiles: one profile under `profile`.
export type ConnectionProfileListResponse = ProfileListResponse<ProfileRow<ConnectionProfile>>;
export interface ConnectionProfileResponse {
  profile: ProfileRow<ConnectionProfile>;
}
export interface ConnectionProfileCreatedResponse {
  profile: CreatedProfile<ConnectionProfile>;
}
export interface ConnectionProfileDeletedResponse {
  success: true;
}
/** Where a profile's context window in force came from. */
export type ContextWindowInForceSource =
  /** An explicit `num_ctx` in an Ollama profile's parameters. */
  | 'num-ctx'
  /** The profile's Max Context. */
  | 'max-context'
  /** Learned from the Ollama server: a Modelfile `num_ctx`, the window it loads the model with, or the 8,192 floor. */
  | 'server-modelfile' | 'server-loaded' | 'server-floor'
  /** Reported by another local server (llama.cpp), which fixes the window when it is started. */
  | 'server-reported'
  /** A local server that has not been asked yet, could not be, or did not say. */
  | 'server-unasked'
  /** A model table (the plugin's or the host's). */
  | 'model-table'
  /** A default for the provider: the model is in no table. */
  | 'provider-default';

/** The window a profile's requests are budgeted against, and where it came from. */
export interface ContextWindowInForce {
  contextWindow: number;
  source: ContextWindowInForceSource;
  /** One sentence for the profile form. */
  description: string;
}

/**
 * `GET /api/v1/connection-profiles/[id]?action=context-window`
 * (`describeContextWindow`, `lib/llm/model-context-data.ts`).
 */
export type ConnectionProfileContextWindowResponse = ContextWindowInForce;

// Image profiles: one profile flat.
export type ImageProfileListRow = ProfileRow<ImageProfile> & { matchingTags?: Tag[]; matchingTagCount?: number };
export type ImageProfileListResponse = ProfileListResponse<ImageProfileListRow>;
export type ImageProfileResponse = ProfileRow<ImageProfile>;
export type ImageProfileCreatedResponse = CreatedProfile<ImageProfile>;

// Embedding profiles: one profile flat; an update says whether it queued re-embedding.
export interface EmbeddingVocabularyStats {
  vocabularySize: number;
  avgDocLength: number;
  includeBigrams: boolean;
  fittedAt: string;
}
export type EmbeddingProfileListRow = ProfileRow<EmbeddingProfile> & {
  vocabularyStats: EmbeddingVocabularyStats | null;
  embeddingStats: { total: number; [count: string]: number } | null;
};
export type EmbeddingProfileListResponse = ProfileListResponse<EmbeddingProfileListRow>;
export type EmbeddingProfileResponse = ProfileRow<EmbeddingProfile>;
export type EmbeddingProfileCreatedResponse = CreatedProfile<EmbeddingProfile>;
export type EmbeddingProfileUpdatedResponse = ProfileRow<EmbeddingProfile> & { reembeddingTriggered: boolean };

/** What an image or embedding delete answers. */
export interface ProfileDeletedMessageResponse {
  message: string;
}
