'use strict';

/**
 * Output schemas for the operational single-purpose commands (logs, sync,
 * migrations, maintenance, file-verify, completion) and `instances
 * restore-key` (see ../schemas.js).
 */

const count = { type: 'integer' };
const str = { type: 'string' };
const nullableStr = { type: ['string', 'null'] };

const migration = {
  type: 'object',
  required: ['id'],
  properties: { id: str, description: str },
};

const appliedMigration = {
  type: 'object',
  required: ['id'],
  properties: {
    id: str,
    completedAt: nullableStr,
    quilltapVersion: nullableStr,
    itemsAffected: { type: ['integer', 'null'] },
    message: nullableStr,
  },
};

module.exports = {
  /** `logs` (without -f): each line parsed, or `{ raw }`; `stream` with several streams. */
  LogLines: {
    type: 'array',
    items: {
      type: 'object',
      properties: { raw: str, stream: str },
    },
  },

  /** `sync`: the server's report. */
  SyncReport: {
    type: 'object',
    required: ['dryRun', 'actions', 'summary'],
    properties: {
      storeId: str,
      storeName: str,
      targetPath: str,
      dryRun: { type: 'boolean' },
      actions: {
        type: 'array',
        items: {
          type: 'object',
          required: ['kind', 'relativePath'],
          properties: {
            kind: str,
            side: nullableStr,
            relativePath: str,
            entryKind: { enum: ['file', 'folder'] },
            reason: str,
            outcome: str,
            error: str,
            sha256: str,
            sizeBytes: count,
          },
        },
      },
      summary: {
        type: 'object',
        required: ['conflicts', 'failed'],
        properties: {
          created: count,
          modified: count,
          deleted: count,
          touched: count,
          described: count,
          conflicts: count,
          skipped: count,
          failed: count,
        },
      },
      warnings: { type: 'array', items: str },
      elapsedMs: { type: 'number' },
    },
  },

  MigrationsStatus: {
    type: 'object',
    required: ['sourceTotal', 'recordedApplied', 'pending', 'retired', 'pendingList', 'retiredList', 'mostRecent'],
    properties: {
      sourceTotal: count,
      recordedApplied: count,
      pending: count,
      retired: count,
      pendingList: { type: 'array', items: migration },
      retiredList: {
        type: 'array',
        items: { type: 'object', required: ['id'], properties: { id: str, completedAt: nullableStr } },
      },
      mostRecent: { anyOf: [{ type: 'null' }, appliedMigration] },
    },
  },

  MigrationsPending: { type: 'array', items: migration },

  MigrationsDryRun: {
    type: 'object',
    required: ['pending', 'migrations'],
    properties: {
      pending: count,
      migrations: {
        type: 'array',
        items: {
          type: 'object',
          required: ['id', 'note'],
          properties: { id: str, description: str, note: str },
        },
      },
    },
  },

  MaintenanceStatus: {
    type: 'object',
    required: [
      'lastMaintenanceSweepAt', 'reapableJobs', 'closedTerminalSessions', 'orphanedMountIndexFiles',
      'staleChats', 'staleChatDays', 'note',
    ],
    properties: {
      lastMaintenanceSweepAt: nullableStr,
      reapableJobs: {
        type: 'object',
        required: ['completed', 'dead'],
        properties: { completed: count, dead: count },
      },
      closedTerminalSessions: count,
      orphanedMountIndexFiles: { type: ['integer', 'null'] },
      staleChats: count,
      staleChatDays: count,
      note: str,
    },
  },

  MaintenanceRun: {
    type: 'object',
    required: ['completedJobs', 'deadJobs', 'terminalRows', 'terminalTranscripts', 'orphanedFiles'],
    properties: {
      completedJobs: count,
      deadJobs: count,
      terminalRows: count,
      terminalTranscripts: count,
      orphanedFiles: count,
    },
  },

  FileVerify: {
    type: 'object',
    required: ['dataDir', 'detectionSupported', 'checked', 'targeted', 'downloaded', 'failed', 'failedNames'],
    properties: {
      dataDir: str,
      detectionSupported: { type: 'boolean' },
      checked: count,
      targeted: count,
      downloaded: count,
      failed: count,
      failedNames: { type: 'array', items: str },
    },
  },

  CompletionScript: {
    type: 'object',
    required: ['shell', 'script'],
    properties: { shell: { enum: ['bash', 'zsh', 'fish'] }, script: str },
  },

  /** `instances restore-key`: what was done. */
  RestoreKey: {
    type: 'object',
    required: [
      'instance', 'dataDir', 'dbkeyPath', 'pepperSource', 'databases', 'proved', 'existing', 'backupPath',
      'passphrase', 'registryPassphrase', 'archivesNeedOldPassphrase',
    ],
    properties: {
      instance: nullableStr,
      dataDir: str,
      dbkeyPath: str,
      pepperSource: { enum: ['environment', 'prompt'] },
      databases: {
        type: 'array',
        items: {
          type: 'object',
          required: ['label', 'filename', 'state', 'ok'],
          properties: {
            label: str,
            filename: str,
            state: { enum: ['encrypted', 'plaintext', 'absent'] },
            ok: { type: ['boolean', 'null'] },
            error: str,
          },
        },
      },
      proved: { type: 'boolean' },
      existing: { enum: ['none', 'same-pepper', 'different-pepper'] },
      backupPath: nullableStr,
      passphrase: { enum: ['set', 'none'] },
      registryPassphrase: { enum: ['updated', 'cleared', null] },
      archivesNeedOldPassphrase: { type: 'boolean' },
    },
  },
};
