/**
 * Knowledge Injector
 *
 * Per-turn retrieval of relevant files from the three Knowledge/ scopes
 * available to the responding character: their own vault, the active
 * chat-project's linked mounts, and the instance-wide Quilltap General
 * mount. Parallels the memory recall renderer (`lib/memory/recall/render.ts`) but operates on the document-chunk
 * index (the same index that powers the unified search tool's `documents`
 * and `knowledge` sources).
 *
 * Each tier runs as an independent scoped search with a distinct literal-
 * boost fraction (`LITERAL_BOOST_CHARACTER` / `_PROJECT` / `_GLOBAL`) so a
 * verbatim hit in the character's own vault outranks the same hit in the
 * project pool, which in turn outranks the same hit in Quilltap General.
 * Hits are merged, deduplicated by chunkId, and greedy-packed by boosted
 * score into a single budget-bounded string.
 *
 * Output is a single formatted string ready to drop into
 * `CommonplaceParts.knowledge`. Each entry is either:
 *
 *   - **Inline**: full file body (≤ 500 tokens by default), with frontmatter
 *     tags surfaced on a header line and a `doc_read_file` pointer footer in
 *     case the LLM wants to re-read with offset/limit.
 *   - **Pointer**: a teaser plus a `doc_read_file` call template. Used when
 *     the file body is too large, when the file is a derived blob (PDF,
 *     DOCX), or when the inline form would exceed the remaining budget.
 *
 * **Lore.** When the caller passes an `atlas` source, each tier's `Atlas/`
 * folder is searched with the same embedding, and every hit the source
 * resolves to an entry of the character's pool joins the same greedy pack —
 * one budget, ranked by score with Knowledge, but held to its own higher
 * floor (`ATLAS_RECALL_MIN_SCORE`). Lore is returned apart
 * (`lore`), as the entry's own block or, for a long entry, the passage that
 * matched: characters have no tools for `Atlas/`, so there is no pointer form.
 *
 * Errors are converted to warnings by the caller — never throw mid-turn.
 *
 * @module chat/context/knowledge-injector
 */

import type { Provider } from '@/lib/schemas/types';
import { generateEmbeddingForUser } from '@/lib/embedding/embedding-service';
import { searchDocumentChunks, type DocumentSearchResult } from '@/lib/mount-index/document-search';
import { bucketMounts } from '@/lib/mount-index/reach';
import { parseFrontmatter } from '@/lib/doc-edit/markdown-parser';
import { formatSelfUri, formatDocStoreUri } from '@/lib/doc-edit/qtap-uri';
import { estimateTokens } from '@/lib/tokens/token-counter';
import { getRepositories } from '@/lib/repositories/factory';
import { readOr } from '@/lib/database/repositories/read-or';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { logEmbeddingSearchDegraded } from '@/lib/embedding/search-degradation-log';
import { ATLAS_RECALL_MIN_SCORE, ATLAS_RECALL_PATH_PREFIX, type AtlasRecallSource } from '@/lib/atlas/prompt-section';
import { getErrorMessage } from '@/lib/error-utils';

const logger = createServiceLogger('KnowledgeInjector');

const DEFAULT_CANDIDATE_LIMIT = 5;
/** A Knowledge file of up to this many tokens arrives whole; a longer one arrives as a pointer. */
export const DEFAULT_INLINE_TOKEN_THRESHOLD = 500;
const DEFAULT_MIN_SCORE = 0.3;
const POINTER_TEASER_MAX_CHARS = 120;

export type KnowledgeTier = 'character' | 'group' | 'project' | 'global';

export interface KnowledgeRetrievalParams {
  characterId: string;
  userId: string;
  embeddingProfileId?: string;
  query: string;
  /**
   * Mount point of the responding character's own vault. The Knowledge/
   * folder under it gets the tightest literal-boost (character tier).
   */
  characterMountPointId?: string | null;
  /**
   * Mount points of the stores belonging to the groups the RESPONDING character
   * is a member of (official + linked). The Knowledge/ folder under each gets
   * the group-tier literal-boost — tighter than project, looser than character.
   */
  groupMountPointIds?: string[];
  /**
   * Mount points linked to the active chat's project. The Knowledge/
   * folder under each gets the project-tier literal-boost.
   */
  projectMountPointIds?: string[];
  /**
   * The Quilltap General singleton mount. Knowledge/ under it gets the
   * loosest literal-boost (global tier). Null when the mount hasn't been
   * provisioned yet (pre-migration tolerance).
   */
  globalMountPointId?: string | null;
  budgetTokens: number;
  provider: Provider;
  /** Override default 0.3 minimum cosine score */
  minScore?: number;
  /** Override default 5 candidates per tier from the chunk search */
  candidateLimit?: number;
  /** Override default 500-token inline threshold */
  inlineTokenThreshold?: number;
  /**
   * Resolves `Atlas/` hits to entries the character can reach and has not
   * already been told of this turn. Absent or null: no lore is searched.
   */
  atlas?: AtlasRecallSource | null;
}

export interface KnowledgeDebugEntry {
  filePath: string;
  tier: KnowledgeTier;
  score: number;
  inline: boolean;
  tokenCount: number;
}

export interface KnowledgeRetrievalResult {
  /** Formatted block ready for CommonplaceParts.knowledge — empty string if nothing fit. */
  content: string;
  /** Estimated token count of `content` for the caller's accounting. */
  tokenCount: number;
  /** Recalled lore blocks, ready to join the named ones — empty string if none fit. */
  lore: string;
  /** Estimated token count of `lore`; spent from the same budget as `content`. */
  loreTokenCount: number;
  debug: KnowledgeDebugEntry[];
}

interface Candidate {
  tier: KnowledgeTier;
  mountPointId: string;
  mountPointName: string;
  chunkId: string;
  filePath: string;
  fileName: string;
  fileType: 'pdf' | 'docx' | 'markdown' | 'txt' | 'json' | 'jsonl' | 'blob';
  score: number;
  /** Heading or short teaser pulled from the matched chunk. */
  pointerTeaser: string;
  /** Body for inline candidates; null when the file should be pointer-only. */
  body: string | null;
  /** Tags/topics extracted from frontmatter when present. */
  fmTags: string | null;
  /** Set for a lore candidate: the entry, rendered whole and as its matched passage. */
  lore?: { entryId: string; full: string; excerpt: string | null };
}

export async function retrieveKnowledgeForTurn(
  params: KnowledgeRetrievalParams,
): Promise<KnowledgeRetrievalResult> {
  const empty: KnowledgeRetrievalResult = { content: '', tokenCount: 0, lore: '', loreTokenCount: 0, debug: [] };

  if (params.budgetTokens <= 0) return empty;
  if (!params.query.trim()) return empty;

  const minScore = params.minScore ?? DEFAULT_MIN_SCORE;
  const candidateLimit = params.candidateLimit ?? DEFAULT_CANDIDATE_LIMIT;
  const inlineThreshold = params.inlineTokenThreshold ?? DEFAULT_INLINE_TOKEN_THRESHOLD;

  // Build the tier plan from the caller's pool. The pool comes from
  // `resolveTieredMountPool`, already deduped (character > group > project >
  // global), so it is bucketed as-is by the shared `bucketMounts` — the same
  // tiers and literal-phrase boosts the scriptorium search uses.
  const tiers: Array<{ tier: KnowledgeTier; mountPointIds: string[]; boost: number }> = bucketMounts({
    characterMountPointId: params.characterMountPointId ?? null,
    participantMountPointIds: [],
    groupMountPointIds: params.groupMountPointIds ?? [],
    projectMountPointIds: params.projectMountPointIds ?? [],
    globalMountPointId: params.globalMountPointId ?? null,
  });

  if (tiers.length === 0) return empty;

  // 1. Embed the query once, share it across all tier searches.
  let embeddingResult;
  try {
    embeddingResult = await generateEmbeddingForUser(
      params.query,
      params.embeddingProfileId,
    );
  } catch (error) {
    logger.warn('Failed to generate embedding for knowledge retrieval', {
      characterId: params.characterId,
      error: getErrorMessage(error),
    });
    return empty;
  }

  // 2. Run each tier's scoped search in parallel.
  const tierHits: Array<{ tier: KnowledgeTier; hits: DocumentSearchResult[] }> = await Promise.all(
    tiers.map(async ({ tier, mountPointIds, boost }) => {
      try {
        const hits = await searchDocumentChunks(embeddingResult.embedding, {
          mountPointIds,
          pathPrefix: 'Knowledge/',
          limit: candidateLimit,
          minScore,
          query: params.query,
          applyLiteralPhraseBoost: true,
          literalBoostFraction: boost,
        });
        return { tier, hits };
      } catch (error) {
        await logEmbeddingSearchDegraded('Knowledge tier search failed, skipping tier', {
          tier,
          characterId: params.characterId,
        }, { error });
        return { tier, hits: [] };
      }
    }),
  );

  // 2b. The same tiers' `Atlas/` folders, when the caller wants lore.
  const atlas = params.atlas ?? null;
  const loreMinScore = Math.max(minScore, ATLAS_RECALL_MIN_SCORE);
  const loreHits: Array<{ tier: KnowledgeTier; hits: DocumentSearchResult[] }> = atlas
    ? await Promise.all(
        tiers.map(async ({ tier, mountPointIds, boost }) => {
          try {
            const hits = await searchDocumentChunks(embeddingResult.embedding, {
              mountPointIds,
              pathPrefix: ATLAS_RECALL_PATH_PREFIX,
              limit: candidateLimit,
              minScore: loreMinScore,
              query: params.query,
              applyLiteralPhraseBoost: true,
              literalBoostFraction: boost,
            });
            return { tier, hits };
          } catch (error) {
            await logEmbeddingSearchDegraded('Lore tier search failed, skipping tier', {
              tier,
              characterId: params.characterId,
            }, { error });
            return { tier, hits: [] };
          }
        }),
      )
    : [];

  const repos = getRepositories();

  // 3. Mount-name lookup table for pointer templates. Read once.
  const mountNames = new Map<string, string>();
  const seenMountIds = new Set<string>();
  for (const { hits } of tierHits) {
    for (const h of hits) seenMountIds.add(h.mountPointId);
  }
  for (const mpId of seenMountIds) {
    try {
      const mp = await repos.docMountPoints.findById(mpId);
      mountNames.set(mpId, mp?.name ?? 'Knowledge Source');
    } catch {
      mountNames.set(mpId, 'Knowledge Source');
    }
  }

  // 4. Build candidates from every tier, dedup by chunkId across tiers
  // (best score wins — already biased toward the tighter tier by the
  // tier-specific literal boost).
  const candidatesByChunkId = new Map<string, Candidate>();

  for (const { tier, hits } of tierHits) {
    for (const hit of hits) {
      try {
        const file = await repos.docMountFiles.findByMountPointAndPath(
          hit.mountPointId,
          hit.relativePath,
        );

        if (!file) {
          continue;
        }

        const teaser = buildPointerTeaser(hit.headingContext, hit.content);

        let body: string | null = null;
        let fmTags: string | null = null;

        if (file.fileType === 'pdf' || file.fileType === 'docx' || file.fileType === 'blob') {
          // Derived blobs are always pointer-only — extracted text is the
          // wrong granularity for recall.
          body = null;
        } else {
          const doc = await readOr(
            null,
            () => repos.docMountDocuments.findByMountPointAndPath(hit.mountPointId, hit.relativePath),
            'the passage is offered as a pointer, without the text of its file',
          );

          if (doc) {
            if (file.fileType === 'markdown') {
              try {
                const fm = parseFrontmatter(doc.content);
                if (fm.data) {
                  fmTags = renderFrontmatterTags(fm.data);
                }
              } catch {
                /* malformed frontmatter — fall back to no tags */
              }
            }

            const bodyTokens = estimateTokens(doc.content, params.provider);
            body = bodyTokens <= inlineThreshold ? doc.content : null;
          }
        }

        const candidate: Candidate = {
          tier,
          mountPointId: hit.mountPointId,
          mountPointName: mountNames.get(hit.mountPointId) ?? hit.mountPointName ?? 'Knowledge Source',
          chunkId: hit.chunkId,
          filePath: hit.relativePath,
          fileName: hit.fileName,
          fileType: file.fileType,
          score: hit.score,
          pointerTeaser: teaser,
          body,
          fmTags,
        };

        const existing = candidatesByChunkId.get(hit.chunkId);
        if (!existing || candidate.score > existing.score) {
          candidatesByChunkId.set(hit.chunkId, candidate);
        }
      } catch {
        /* candidate construction failed — skip this hit */
      }
    }
  }

  // 4b. Lore candidates: one per entry (its best-scoring passage). A hit the
  // source does not resolve — a note, a shadowed or archived entry, one
  // already named this turn — is dropped here.
  const loreByEntryId = new Map<string, Candidate>();
  if (atlas) {
    for (const { tier, hits } of loreHits) {
      for (const hit of hits) {
        try {
          const block = atlas.resolve(hit);
          if (!block) continue;
          const existing = loreByEntryId.get(block.entryId);
          if (existing && existing.score >= hit.score) continue;
          loreByEntryId.set(block.entryId, {
            tier,
            mountPointId: hit.mountPointId,
            mountPointName: hit.mountPointName,
            chunkId: hit.chunkId,
            filePath: hit.relativePath,
            fileName: hit.fileName,
            fileType: 'markdown',
            score: hit.score,
            pointerTeaser: '',
            body: null,
            fmTags: null,
            lore: { entryId: block.entryId, full: block.full, excerpt: block.excerpt },
          });
        } catch {
          /* resolution failed — skip this hit */
        }
      }
    }
  }

  logger.debug('Knowledge and lore candidates gathered', {
    characterId: params.characterId,
    tiers: tiers.map(t => `${t.tier}:${t.mountPointIds.length}`),
    queryLength: params.query.length,
    minScore,
    loreMinScore,
    budgetTokens: params.budgetTokens,
    knowledgeHits: tierHits.reduce((sum, t) => sum + t.hits.length, 0),
    knowledgeCandidates: candidatesByChunkId.size,
    loreSearched: !!atlas,
    loreHits: loreHits.flatMap(t => t.hits.map(h => ({ path: h.relativePath, score: Number(h.score.toFixed(3)) }))),
    loreCandidates: loreByEntryId.size,
  });

  if (candidatesByChunkId.size === 0 && loreByEntryId.size === 0) return empty;

  // 5. Greedy pack into the budget. Try each candidate inline first (when
  // it has a body); if the inline form would overflow, demote to pointer.
  // After a single pass we stop the moment the next entry won't fit.
  const candidates = [...candidatesByChunkId.values(), ...loreByEntryId.values()].sort((a, b) => b.score - a.score);

  const sections: string[] = [];
  const loreSections: string[] = [];
  let loreTokens = 0;
  const debug: KnowledgeDebugEntry[] = [];
  const seenFilePaths = new Set<string>();
  let runningTokens = 0;

  for (const c of candidates) {
    // Two chunks of the same file shouldn't both surface here.
    const fileKey = `${c.mountPointId}::${c.filePath}`;
    if (seenFilePaths.has(fileKey)) continue;
    seenFilePaths.add(fileKey);

    let rendered = '';
    let renderedTokens = 0;
    let inlined = false;

    if (c.lore) {
      // The whole entry when it is short and fits; otherwise the passage that
      // matched. An entry that fits neither way is passed over, not a stop:
      // there is no pointer to fall back on.
      const fullTokens = estimateTokens(c.lore.full, params.provider);
      if (fullTokens <= inlineThreshold && runningTokens + fullTokens <= params.budgetTokens) {
        rendered = c.lore.full;
        renderedTokens = fullTokens;
        inlined = true;
      } else if (c.lore.excerpt) {
        rendered = c.lore.excerpt;
        renderedTokens = estimateTokens(rendered, params.provider);
      }
      if (!rendered || runningTokens + renderedTokens > params.budgetTokens) continue;
      loreSections.push(rendered);
      loreTokens += renderedTokens;
      runningTokens += renderedTokens;
      debug.push({ filePath: c.filePath, tier: c.tier, score: c.score, inline: inlined, tokenCount: renderedTokens });
      continue;
    }

    if (c.body !== null) {
      rendered = renderInlineEntry(c);
      renderedTokens = estimateTokens(rendered, params.provider);
      if (runningTokens + renderedTokens <= params.budgetTokens) {
        inlined = true;
      } else {
        rendered = renderPointerEntry(c);
        renderedTokens = estimateTokens(rendered, params.provider);
      }
    } else {
      rendered = renderPointerEntry(c);
      renderedTokens = estimateTokens(rendered, params.provider);
    }

    if (runningTokens + renderedTokens > params.budgetTokens) {
      break;
    }

    sections.push(rendered);
    runningTokens += renderedTokens;
    debug.push({
      filePath: c.filePath,
      tier: c.tier,
      score: c.score,
      inline: inlined,
      tokenCount: renderedTokens,
    });
  }

  if (sections.length === 0 && loreSections.length === 0) return empty;

  logger.debug('Knowledge and lore packed', {
    characterId: params.characterId,
    knowledgeEntries: sections.length,
    loreEntries: loreSections.length,
    knowledgeTokens: runningTokens - loreTokens,
    loreTokens,
    budgetTokens: params.budgetTokens,
  });

  return {
    content: sections.join('\n\n'),
    tokenCount: runningTokens - loreTokens,
    lore: loreSections.join('\n\n'),
    loreTokenCount: loreTokens,
    debug,
  };
}

function tierLabel(tier: KnowledgeTier): string {
  if (tier === 'character') return 'character';
  if (tier === 'group') return 'group';
  if (tier === 'project') return 'project';
  return 'general';
}

/**
 * Canonical qtap:// URI for a knowledge candidate. The `character` tier IS the
 * acting character's own vault, so it gets the stable `qtap://self/…` form;
 * every other tier addresses its store by name (model-only context).
 */
function knowledgeUri(c: Candidate): string {
  if (c.tier === 'character') return formatSelfUri(c.filePath);
  return formatDocStoreUri({
    mountPointName: c.mountPointName,
    mountPointId: c.mountPointId,
    path: c.filePath,
  });
}

function renderInlineEntry(c: Candidate): string {
  const uri = knowledgeUri(c);
  const lines: string[] = [];
  lines.push(`### Knowledge (${tierLabel(c.tier)}) — ${uri}`);
  if (c.fmTags) {
    lines.push(`Tags: ${c.fmTags}`);
  }
  lines.push('');
  lines.push((c.body ?? '').trimEnd());
  lines.push('');
  lines.push(
    `If you need to re-read with offset/limit: doc_read_file(uri="${uri}")`,
  );
  return lines.join('\n');
}

function renderPointerEntry(c: Candidate): string {
  const uri = knowledgeUri(c);
  const lines: string[] = [];
  lines.push(`### Knowledge (${tierLabel(c.tier)}) — ${uri}`);
  if (c.pointerTeaser) {
    lines.push(`Why: ${c.pointerTeaser}`);
  }
  if (c.fmTags) {
    lines.push(`Tags: ${c.fmTags}`);
  }
  lines.push(
    `Read with: doc_read_file(uri="${uri}")`,
  );
  return lines.join('\n');
}

function buildPointerTeaser(headingContext: string | null, chunkContent: string): string {
  const heading = headingContext?.trim();
  if (heading) return heading;
  const collapsed = chunkContent.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= POINTER_TEASER_MAX_CHARS) return collapsed;
  // Trim to last word boundary within the cap, then ellipsis.
  const cut = collapsed.slice(0, POINTER_TEASER_MAX_CHARS);
  const lastSpace = cut.lastIndexOf(' ');
  const trimmed = lastSpace > 60 ? cut.slice(0, lastSpace) : cut;
  return `${trimmed.replace(/[.,;:!?-]+$/, '')}…`;
}

function renderFrontmatterTags(data: Record<string, unknown>): string | null {
  const parts: string[] = [];

  const tagsValue = data.tags;
  if (Array.isArray(tagsValue)) {
    const items = tagsValue.filter(t => typeof t === 'string').map(t => String(t).trim()).filter(Boolean);
    if (items.length > 0) parts.push(items.join(', '));
  } else if (typeof tagsValue === 'string' && tagsValue.trim()) {
    parts.push(tagsValue.trim());
  }

  const topicsValue = data.topics;
  if (Array.isArray(topicsValue)) {
    const items = topicsValue.filter(t => typeof t === 'string').map(t => String(t).trim()).filter(Boolean);
    if (items.length > 0) parts.push(items.join(', '));
  } else if (typeof topicsValue === 'string' && topicsValue.trim()) {
    parts.push(topicsValue.trim());
  }

  if (parts.length === 0) return null;
  return parts.join(' · ');
}
