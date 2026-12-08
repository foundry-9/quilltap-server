/**
 * The `/api/v1/memories` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';

export const memories = defineResource({
  name: 'memories',
  routes: {
    '/api/v1/memories': {
      GET: { default: {}, actions: { 'maintenance-status': {}, embeddings: {}, 'maintenance-config': {}, 'extraction-limits-config': {}, 'recall-config': {}, 'consolidation-config': {}, 'extraction-mode-config': {}, 'backfill-embeddings': {}, 'character-memory-counts': {}, 'regenerate-all': {} } },
      POST: { default: {}, actions: { search: {}, maintain: {}, repair: {}, embeddings: {}, 'maintenance-config': {}, 'extraction-limits-config': {}, 'recall-config': {}, 'consolidation-config': {}, 'extraction-mode-config': {}, 'backfill-embeddings': {}, 'regenerate-all': {}, 'anchor-gate-probe': {} } },
      PUT: { actions: { embeddings: {} } },
      DELETE: { default: {} },
    },
    '/api/v1/memories/[id]': {
      GET: { default: {} },
      PUT: { default: {} },
      DELETE: { default: {} },
    },
  },
});
