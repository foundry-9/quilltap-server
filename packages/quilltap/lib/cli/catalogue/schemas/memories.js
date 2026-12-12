'use strict';

/** Output schemas for the memories commands (see ../schemas.js). */

const str = { type: 'string' };
const strOrNull = { type: ['string', 'null'] };
const numOrNull = { type: ['number', 'null'] };
const idList = { type: 'array', items: str };

/** One memory as `ls`, `find` and `show` print it (memories-commands.js rowToJson). */
const memoryRow = {
  type: 'object',
  required: [
    'id', 'characterId', 'source', 'tier', 'keystone', 'hasEmbedding', 'keywords', 'tags',
    'relatedMemoryIds', 'consolidatedFrom', 'summary', 'content', 'createdAt',
  ],
  properties: {
    id: str,
    characterId: str,
    holder: strOrNull,
    aboutCharacterId: strOrNull,
    aboutCharacter: strOrNull,
    chatId: strOrNull,
    chatTitle: strOrNull,
    projectId: strOrNull,
    projectName: strOrNull,
    sourceMessageId: strOrNull,
    source: strOrNull,
    tier: str,
    supersededById: strOrNull,
    consolidatedFrom: { type: 'array' },
    consolidatedAt: strOrNull,
    keystone: { type: 'boolean' },
    importance: numOrNull,
    reinforcedImportance: numOrNull,
    reinforcementCount: numOrNull,
    lastReinforcedAt: strOrNull,
    lastAccessedAt: strOrNull,
    hasEmbedding: { type: 'boolean' },
    keywords: { type: 'array' },
    tags: { type: 'array' },
    relatedMemoryIds: { type: 'array' },
    summary: strOrNull,
    content: strOrNull,
    createdAt: strOrNull,
    updatedAt: strOrNull,
  },
};

/** A node of the related-memory graph (graphToJson): a memory, a cycle back-edge or a missing target. */
const graphNode = {
  anyOf: [
    { type: 'null' },
    {
      type: 'object',
      required: ['id', 'cycle'],
      properties: { id: str, cycle: { type: 'boolean' } },
    },
    {
      type: 'object',
      required: ['id', 'missing'],
      properties: { id: str, missing: { type: 'boolean' } },
    },
    {
      type: 'object',
      required: ['id', 'children'],
      properties: { id: str, summary: strOrNull, reinforcedImportance: numOrNull, children: { type: 'array' } },
    },
  ],
};

const holderRef = { type: 'object', required: ['id', 'name'], properties: { id: str, name: strOrNull } };

module.exports = {
  MemoryList: {
    type: 'object',
    required: ['sort', 'count', 'memories'],
    properties: {
      sort: { enum: ['reinforcedImportance', 'importance'] },
      count: { type: 'integer' },
      memories: { type: 'array', items: memoryRow },
    },
  },
  MemoryFind: {
    type: 'object',
    required: ['pattern', 'in', 'count', 'memories'],
    properties: {
      pattern: str,
      in: { enum: ['summary', 'content', 'both'] },
      count: { type: 'integer' },
      memories: { type: 'array', items: memoryRow },
    },
  },
  MemoryGrep: {
    anyOf: [
      {
        // The text search.
        type: 'object',
        required: ['pattern', 'ignoreCase', 'count', 'matches'],
        properties: {
          pattern: str,
          ignoreCase: { type: 'boolean' },
          count: { type: 'integer' },
          matches: {
            type: 'array',
            items: {
              type: 'object',
              required: ['id', 'matches'],
              properties: {
                id: str,
                holder: strOrNull,
                aboutCharacter: strOrNull,
                chatTitle: strOrNull,
                importance: numOrNull,
                matches: {
                  type: 'array',
                  items: {
                    type: 'object',
                    required: ['line', 'text', 'context', 'matchIndexInContext'],
                    properties: {
                      line: { type: 'integer' },
                      text: str,
                      context: idList,
                      matchIndexInContext: { type: 'integer' },
                    },
                  },
                },
              },
            },
          },
        },
      },
      {
        // --semantic: the server's search answer as it came.
        type: ['object', 'null'],
        properties: { memories: { type: 'array' }, usedEmbedding: { type: 'boolean' } },
      },
    ],
  },
  MemoryShow: {
    ...memoryRow,
    properties: {
      ...memoryRow.properties,
      related: graphNode,
      graphMeta: {
        type: 'object',
        required: ['visited', 'cycles', 'truncated'],
        properties: { visited: { type: 'integer' }, cycles: { type: 'integer' }, truncated: { type: 'boolean' } },
      },
    },
  },
  MemoryTree: {
    type: 'object',
    required: ['root', 'visited', 'cycles', 'truncated', 'depth', 'maxNodes'],
    properties: {
      root: graphNode,
      visited: { type: 'integer' },
      cycles: { type: 'integer' },
      truncated: { type: 'boolean' },
      depth: { type: 'integer' },
      maxNodes: { type: 'integer' },
    },
  },
  MemoryStatus: {
    type: 'object',
    required: ['holders'],
    properties: {
      holders: {
        type: 'array',
        items: {
          type: 'object',
          required: ['holder', 'counts', 'tiers', 'aboutDistribution', 'embeddings', 'graph', 'top', 'maintenance'],
          properties: {
            holder: holderRef,
            counts: {
              type: 'object',
              required: ['total', 'auto', 'manual'],
              properties: { total: { type: 'integer' }, auto: { type: 'integer' }, manual: { type: 'integer' } },
            },
            tiers: {
              type: 'object',
              required: ['hot', 'cold', 'consolidated'],
              properties: { hot: { type: 'integer' }, cold: { type: 'integer' }, consolidated: { type: 'integer' } },
            },
            aboutDistribution: {
              type: 'object',
              required: ['selfReferential', 'aboutOthers', 'legacy'],
              properties: {
                selfReferential: { type: 'integer' },
                aboutOthers: { type: 'integer' },
                legacy: { type: 'integer' },
              },
            },
            embeddings: {
              type: 'object',
              required: ['present', 'missing'],
              properties: { present: { type: 'integer' }, missing: { type: 'integer' } },
            },
            graph: {
              type: 'object',
              required: ['withLinks', 'isolated', 'avgDegree', 'maxDegree', 'danglingEdges'],
              properties: {
                withLinks: { type: 'integer' },
                isolated: { type: 'integer' },
                avgDegree: { type: 'number' },
                maxDegree: { type: 'integer' },
                danglingEdges: { type: 'integer' },
              },
            },
            top: {
              type: 'array',
              items: {
                type: 'object',
                required: ['id'],
                properties: { id: str, summary: strOrNull, reinforcedImportance: numOrNull },
              },
            },
            maintenance: {
              type: 'object',
              required: ['recentJobs', 'ledger', 'ledgerReachable'],
              properties: {
                recentJobs: { type: 'array' },
                ledger: { type: ['object', 'null'] },
                ledgerReachable: { type: 'boolean' },
              },
            },
          },
        },
      },
    },
  },
  MemoryValidate: {
    type: 'object',
    required: ['scanned', 'characterIds', 'totals', 'holders'],
    properties: {
      scanned: { enum: ['single', 'all'] },
      characterIds: idList,
      totals: {
        type: 'object',
        required: [
          'nodes', 'edges', 'danglingEdges', 'danglingConsolidatedFrom', 'digestsWithDanglingMembers',
          'danglingSupersededBy', 'missingEmbeddings',
        ],
        properties: {
          nodes: { type: 'integer' },
          edges: { type: 'integer' },
          danglingEdges: { type: 'integer' },
          danglingConsolidatedFrom: { type: 'integer' },
          digestsWithDanglingMembers: { type: 'integer' },
          danglingSupersededBy: { type: 'integer' },
          missingEmbeddings: { type: 'integer' },
        },
      },
      holders: {
        type: 'array',
        items: { type: 'object', required: ['holder'], properties: { holder: holderRef } },
      },
      repair: { type: ['object', 'null'] },
    },
  },
  MemoryKeystone: {
    type: 'object',
    required: ['id', 'keystone', 'changed'],
    properties: {
      id: str,
      keystone: { type: 'boolean' },
      changed: { type: 'boolean' },
      wouldBe: { type: 'boolean' },
      dryRun: { type: 'boolean' },
    },
  },
  MemoryMaintain: {
    // The server's answer as it came: `{ report }`, `{ reports }`, `{ jobId }` or `{ jobIds }`.
    type: ['object', 'null'],
    properties: {
      report: { type: 'object' },
      reports: { type: 'array' },
      jobId: str,
      jobIds: idList,
    },
  },
};

// `memories status` without --character answers one summary row per holder
// (the same in text and JSON); with --character, the holder in full.
const statusSummaryRow = {
  type: 'object',
  required: ['holder', 'total', 'auto', 'manual', 'hot', 'cold', 'digests', 'missingEmbeddings', 'danglingEdges', 'lastJob'],
  additionalProperties: false,
  properties: {
    holder: holderRef,
    total: { type: 'integer' },
    auto: { type: 'integer' },
    manual: { type: 'integer' },
    hot: { type: 'integer' },
    cold: { type: 'integer' },
    digests: { type: 'integer' },
    missingEmbeddings: { type: 'integer' },
    danglingEdges: { type: 'integer' },
    lastJob: {
      type: ['object', 'null'],
      properties: { id: { type: 'string' }, status: { type: 'string' }, updatedAt: { type: 'string' } },
    },
  },
};
const fullHolder = module.exports.MemoryStatus.properties.holders.items;
module.exports.MemoryStatus.properties.holders.items = { anyOf: [statusSummaryRow, fullHolder] };
