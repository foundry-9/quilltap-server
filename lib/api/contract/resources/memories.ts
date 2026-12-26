/**
 * The `/api/v1/memories` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, destructive, read, write } from '../define';
import {
  anchorGateProbeSchema,
  backfillStartSchema,
  consolidationConfigSchema,
  deleteChatMemoriesQuery,
  extractionLimitsConfigSchema,
  extractionModeConfigSchema,
  generateEmbeddingsSchema,
  listMemoriesQuery,
  maintenanceConfigSchema,
  memoryCharacterQuery,
  rebuildIndexSchema,
  recallConfigSchema,
  repairSchema,
  searchMemorySchema,
  updateMemorySchema,
} from '../schemas/memories';

export const memories = defineResource({
  name: 'memories',
  houseName: 'The Commonplace Book',
  summary: 'Character memories, their embeddings, and the maintenance, extraction and recall settings that govern them',
  routes: {
    '/api/v1/memories': {
      GET: {
        default: read("List a character's memories (filtered, sorted, paged), count a chat's, or list a message's swipe group's", {
          query: listMemoriesQuery,
          response: 'MemoryListResponse',
        }),
        actions: {
          'maintenance-status': read('Read the maintenance ledger: last run and outcome per phase, for one character or all', { query: memoryCharacterQuery }),
          embeddings: read("Report how many of a character's memories have embeddings", { query: memoryCharacterQuery }),
          'maintenance-config': read('Read the memory maintenance settings'),
          'extraction-limits-config': read('Read the per-hour memory extraction rate limits'),
          'recall-config': read('Read the recall relevance settings'),
          'consolidation-config': read('Read the consolidation settings'),
          'extraction-mode-config': read('Read the extraction grain settings'),
          'backfill-embeddings': read('Report memories still missing embeddings and embedding jobs in flight'),
          'character-memory-counts': read('List characters with memory counts by tier, nearest their cap first'),
          'regenerate-all': read('Report the regenerate-all jobs still pending or running'),
        },
      },
      POST: {
        default: write('Create a manual memory through the admission gate; answers 200 when it folds into an existing row; calls the embedding provider'),
        actions: {
          search: read("Search a character's memories, cold rows included, without stamping access; calls the embedding provider", {
            input: searchMemorySchema,
            response: 'MemorySearchResponse',
          }),
          maintain: write('Run memory maintenance: a dry run reports in-process (may call the LLM provider); otherwise enqueues a job per character'),
          repair: write('Find links to missing memories and memories without embeddings; a live run scrubs the links and queues embedding jobs', { input: repairSchema }),
          embeddings: write("Generate missing embeddings for a character's memories now; calls the embedding provider", { input: generateEmbeddingsSchema }),
          'maintenance-config': write('Update the memory maintenance settings; per-phase toggles merge into the stored ones', { input: maintenanceConfigSchema }),
          'extraction-limits-config': write('Update the per-hour memory extraction rate limits', { input: extractionLimitsConfigSchema }),
          'recall-config': write('Update the recall relevance settings', { input: recallConfigSchema }),
          'consolidation-config': write('Update the consolidation settings', { input: consolidationConfigSchema }),
          'extraction-mode-config': write('Update the extraction grain settings', { input: extractionModeConfigSchema }),
          'backfill-embeddings': write('Enqueue embedding jobs for a batch of memories missing an embedding', { input: backfillStartSchema }),
          'regenerate-all': destructive("Cancel any regenerate sweep in flight (a scene close's own extraction jobs are left) and enqueue a fresh one that wipes and re-extracts each chat's extracted memories; manual, keystone, cold and scene-close memories and digests with surviving members are kept"),
          'anchor-gate-probe': read("Measure whether the episodic anchor line suppresses gate reinforcement on a character's recent memories; calls the embedding provider", { input: anchorGateProbeSchema }),
        },
      },
      PUT: {
        actions: {
          embeddings: read("Reload a character's vector index from its memory rows and report the counts", { input: rebuildIndexSchema }),
        },
      },
      DELETE: {
        default: destructive("Delete a chat's extracted memories; manual, keystone, cold and scene-close memories and digests with surviving members are kept", { query: deleteChatMemoriesQuery }),
      },
    },
    '/api/v1/memories/[id]': {
      GET: { default: read('Get one memory with its tag details; does not stamp access') },
      PUT: {
        default: write('Edit a memory through the edit chokepoint; changed text is re-embedded by the embedding provider; 409 when `loaded` is sent and a changed field no longer holds that value', {
          input: updateMemorySchema,
          response: 'MemoryUpdatedResponse',
        }),
      },
      DELETE: { default: destructive('Delete a memory, scrubbing every link to it and evicting its vector') },
    },
  },
});
