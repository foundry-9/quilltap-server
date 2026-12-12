'use strict';

/**
 * Output schemas for the three developer diagnostics (see ../schemas.js):
 * memory-diff, recall-replay and anchor-probe. The last two pass the server's
 * result through as `data`, so their schemas name the fields the CLI's own
 * text reads and leave the rest open.
 */

const num = { type: ['number', 'null'] };
const str = { type: 'string' };

const recallRow = {
  type: 'object',
  required: ['memoryId', 'summary', 'cosine', 'selected'],
  properties: {
    memoryId: str,
    summary: str,
    kind: str,
    occurredAt: { type: ['string', 'null'] },
    narrativeTime: { type: ['string', 'null'] },
    createdAt: str,
    keywords: { type: 'array', items: str },
    cosine: { type: 'number' },
    salience: num,
    blendedBefore: num,
    multiplier: num,
    fired: { type: 'array', items: str },
    blendedAfter: num,
    selected: { type: 'boolean' },
  },
};

const band = {
  type: 'object',
  required: ['reinforce', 'nearDuplicate'],
  properties: { reinforce: { type: 'integer' }, nearDuplicate: { type: 'integer' } },
};

module.exports = {
  /** memory-diff: what it wrote. */
  MemoryDiff: {
    type: 'object',
    required: ['chatId', 'existingFile', 'existingCount', 'extractedFile', 'extractedCount', 'serverReportedCount', 'turns', 'failedTurns'],
    additionalProperties: false,
    properties: {
      chatId: str,
      existingFile: str,
      existingCount: { type: 'integer' },
      extractedFile: str,
      extractedCount: { type: 'integer' },
      // The server's own count from its `done` event; null when it sent none.
      serverReportedCount: { type: ['integer', 'null'] },
      turns: { type: 'integer' },
      failedTurns: { type: 'integer' },
    },
  },

  /** recall-replay: the server's replay result. */
  RecallReplay: {
    type: 'object',
    required: ['chatId', 'characterId', 'characterName', 'turnIndex', 'totalTurns', 'query', 'oldPath', 'newPath'],
    properties: {
      chatId: str,
      characterId: str,
      characterName: str,
      turnIndex: { type: 'integer' },
      totalTurns: { type: 'integer' },
      signals: { type: ['object', 'null'] },
      query: str,
      clockIso: str,
      oldPath: { type: 'array', items: recallRow },
      newPath: { type: 'array', items: recallRow },
      fallbackPath: { type: 'array', items: recallRow },
      oldHeadSize: { type: 'integer' },
      newHeadSize: { type: 'integer' },
      tuning: str,
      signalsPinned: { type: 'boolean' },
      asOf: { type: ['string', 'null'] },
      excludedAfterAsOf: { type: 'integer' },
      ring: { type: 'array', items: str },
      ringSource: { enum: ['debug-log', 'chat'] },
      pools: { type: 'object' },
      warnings: { type: 'array', items: str },
      trace: { type: 'array' },
    },
  },

  /** anchor-probe: the server's probe result. */
  AnchorProbe: {
    type: 'object',
    required: ['characterId', 'sampled', 'anchoredRows', 'anchored', 'anchorFree', 'crossedOnlyWithoutAnchors', 'rows'],
    properties: {
      characterId: str,
      sampled: { type: 'integer' },
      anchoredRows: { type: 'integer' },
      thresholds: {
        type: 'object',
        properties: { reinforce: { type: 'number' }, nearDuplicate: { type: 'number' } },
      },
      anchored: band,
      anchorFree: band,
      crossedOnlyWithoutAnchors: { type: 'integer' },
      embeddingsGenerated: { type: 'integer' },
      lexicalProfile: { type: 'boolean' },
      note: { type: ['string', 'null'] },
      rows: {
        type: 'array',
        items: {
          type: 'object',
          required: ['memoryId', 'summary', 'hasAnchorLine'],
          properties: {
            memoryId: str,
            summary: str,
            createdAt: str,
            hasAnchorLine: { type: 'boolean' },
            anchoredBest: num,
            anchoredBestId: { type: ['string', 'null'] },
            anchoredAction: { type: ['string', 'null'] },
            anchorFreeBest: num,
            anchorFreeBestId: { type: ['string', 'null'] },
            anchorFreeAction: { type: ['string', 'null'] },
          },
        },
      },
    },
  },
};
