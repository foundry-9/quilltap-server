/**
 * What deleting all data removes, counted: the summary the delete service
 * answers with (`lib/backup/restore/delete-service.ts`) and the rows the Delete
 * All Data card shows of it.
 *
 * Client-safe.
 *
 * @module lib/backup/delete-summary
 */

/**
 * Summary of deleted data counts
 */
export interface DeleteSummary {
  characters: number;
  chats: number;
  tags: number;
  /** Stored files (document-store links with meta) the deletion removes. */
  files: number;
  memories: number;
  apiKeys: number;
  /**
   * Archived-character bundles (`files/<id>/` with a `bundle.json` sidecar)
   * present at the time of the operation. In a preview this is the count on hand; after a
   * deletion it is the count kept (when `keepArchivedCharacterBundles`) or
   * the count actually deleted (when not) — read alongside `archiveBundlesKept`.
   */
  archiveBundles: number;
  /** True when the operation spared the archive bundles. */
  archiveBundlesKept: boolean;
  projects: number;
  profiles: {
    connection: number;
    image: number;
    embedding: number;
  };
  templates: {
    prompt: number;
    roleplay: number;
  };
  /**
   * In sentences for the person, what the deletion cannot reach (in a preview)
   * or what went wrong with it or after it. Absent when there is nothing to say.
   */
  warnings?: string[];
}

/** The counted rows of a delete summary, in display order (templates follow separately). */
export const SUMMARY_ROWS: ReadonlyArray<{ label: string; count: (summary: DeleteSummary) => number }> = [
  { label: 'Characters', count: (s) => s.characters },
  { label: 'Chats', count: (s) => s.chats },
  { label: 'Projects', count: (s) => s.projects },
  { label: 'Tags', count: (s) => s.tags },
  { label: 'Files', count: (s) => s.files },
  { label: 'Memories', count: (s) => s.memories },
  { label: 'API Keys', count: (s) => s.apiKeys },
  { label: 'Connection Profiles', count: (s) => s.profiles.connection },
  { label: 'Image Profiles', count: (s) => s.profiles.image },
  { label: 'Embedding Profiles', count: (s) => s.profiles.embedding },
]

/** The template rows, shown when either has any. */
export const TEMPLATE_ROWS: ReadonlyArray<{ label: string; count: (summary: DeleteSummary) => number }> = [
  { label: 'Prompt Templates', count: (s) => s.templates.prompt },
  { label: 'Roleplay Templates', count: (s) => s.templates.roleplay },
]

/** Everything the deletion removes (archive bundles are reported apart). */
export function getTotalCount(summary: DeleteSummary): number {
  return [...SUMMARY_ROWS, ...TEMPLATE_ROWS].reduce((sum, row) => sum + row.count(summary), 0)
}
