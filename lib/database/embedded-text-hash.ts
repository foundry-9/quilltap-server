/**
 * The hash an embedding job stamps on the text it embedded.
 *
 * An `EMBEDDING_GENERATE` job reads a chunk's text, calls the provider, and
 * writes the vector back much later — in the job child, a buffered write the
 * parent replays at commit. If the chunk was re-rendered in between, that
 * vector belongs to text the row no longer holds, and nothing would ever
 * re-embed it (the "no embedding yet" gate is satisfied). So the job passes
 * this hash with its write, and `updateEmbedding` applies the vector only
 * when the row's current text hashes the same (refactor 4.13 §5.3).
 *
 * Memories have the same race (#907) and their own hash,
 * {@link embeddedMemoryHash}, passed as `expectedTextHash` to
 * `memoryIndex.upsert`.
 *
 * @module database/embedded-text-hash
 */

import { createHash } from 'crypto';
import type { Memory } from '@/lib/schemas/types';

export function embeddedTextHash(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** The fields of a memory its embedded text is built from. */
export type EmbeddedMemoryFields = Pick<Memory, 'summary' | 'content'> &
  Partial<Pick<Memory, 'occurredAt' | 'narrativeTime' | 'entities'>>;

/**
 * The hash of what a memory is embedded from: every field `embeddingTextFor`
 * reads. The fields are hashed, not the rendered text, because the rendered
 * anchor date depends on the memory calendar's time zone, and a zone change is
 * not an edit. An absent anchor hashes as an empty one.
 */
export function embeddedMemoryHash(memory: EmbeddedMemoryFields): string {
  return embeddedTextHash(
    JSON.stringify([
      memory.summary,
      memory.content,
      memory.occurredAt ?? null,
      memory.narrativeTime ?? null,
      memory.entities ?? [],
    ]),
  );
}
