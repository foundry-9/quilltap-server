/**
 * What the API-key routes answer (API contract §5.9): the operations the CLI
 * calls or that three or more client call sites call. The handler builds its
 * body as the type named here, and each client reads it as that type.
 *
 * Data layer: types only, over the entities in `lib/schemas/`.
 */

import type { ApiKey } from '@/lib/schemas/types';

/**
 * One row of `GET /api/v1/api-keys`: the key's record with its secret masked.
 * A type alias rather than an interface, so a reader that takes any record
 * accepts it.
 */
export type ApiKeyListRow = Pick<ApiKey, 'id' | 'provider' | 'label' | 'isActive' | 'lastUsed' | 'createdAt' | 'updatedAt'> & {
  /** The key's first and last characters with the middle masked; never the key itself. */
  keyPreview: string;
};

/** `GET /api/v1/api-keys`: newest first. */
export interface ApiKeyListResponse {
  apiKeys: ApiKeyListRow[];
  count: number;
}
