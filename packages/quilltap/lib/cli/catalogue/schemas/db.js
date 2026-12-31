'use strict';

/** Output schemas for the db commands (see ../schemas.js). */

const str = { type: 'string' };
const strOrNull = { type: ['string', 'null'] };
const int = { type: 'integer' };
const intOrNull = { type: ['integer', 'null'] };
const bool = { type: 'boolean' };
const obj = { type: 'object' };
const objects = { type: 'array', items: obj };
const strings = { type: 'array', items: str };

/** A row with an id. */
const idRow = { type: 'object', required: ['id'], properties: { id: str } };

/** `lock status`: the lock's assessment. */
const LockStatus = {
  type: 'object',
  required: ['lockPath', 'state', 'display'],
  properties: {
    lockPath: str,
    state: { enum: ['absent', 'corrupt', 'active', 'suspect', 'stale'] },
    display: { enum: ['NONE', 'CORRUPT', 'ACTIVE', 'SUSPECT', 'STALE'] },
    reason: str,
    pid: { type: ['integer', 'null'] },
    hostname: strOrNull,
    environment: strOrNull,
    processTitle: strOrNull,
    startedAt: strOrNull,
    host: strOrNull,
    port: intOrNull,
    lastHeartbeat: strOrNull,
    sameHost: bool,
    alive: bool,
    isNode: bool,
    heartbeatAgeMs: { type: ['number', 'null'] },
    heartbeatFresh: bool,
    possiblyHung: bool,
    history: objects,
  },
};

/** `lock clean` / `lock override`: what was found and whether it went. */
const LockRemoval = {
  type: 'object',
  required: ['lockPath', 'state', 'removed'],
  properties: {
    lockPath: str,
    state: { enum: ['absent', 'corrupt', 'active', 'suspect', 'stale'] },
    removed: bool,
    reason: str,
    pid: { type: ['integer', 'null'] },
    hostname: strOrNull,
    environment: strOrNull,
    processTitle: strOrNull,
    startedAt: strOrNull,
    host: strOrNull,
    port: intOrNull,
    lastHeartbeat: strOrNull,
  },
};

const integrityResult = {
  type: 'object',
  required: ['target', 'ok', 'openable', 'issues'],
  properties: {
    target: str,
    ok: bool,
    openable: bool,
    integrityCheck: strOrNull,
    issues: { type: 'array', items: { type: 'object', required: ['pragma', 'message'], properties: { pragma: str, message: str } } },
    durationMs: int,
    reason: str,
  },
};

module.exports = {
  /**
   * `db sql`: a query's rows (BLOBs as { blob: { bytes } }), or a statement's
   * changes, with whether other rows changed too; its preview is { statement,
   * database, previewed, changes, reason, otherRows, otherRowsMayChangeIn }
   * (with --dry-run, marked dryRun). otherRows is a net row count per table.
   */
  DbSql: {
    anyOf: [
      { type: 'array', items: obj },
      { type: 'object', required: ['changes', 'lastInsertRowid'], properties: { changes: int, lastInsertRowid: { type: 'number' }, otherRowsChanged: { type: ['boolean', 'null'] } } },
      {
        type: 'object',
        required: ['statement', 'database', 'previewed', 'changes'],
        properties: {
          statement: str,
          database: { enum: ['main', 'logs', 'mounts'] },
          previewed: bool,
          changes: intOrNull,
          reason: strOrNull,
          otherRows: { type: ['object', 'null'], additionalProperties: int },
          otherRowsMayChangeIn: { type: ['array', 'null'], items: str },
        },
      },
    ],
  },

  /** `db tables`: the table names. */
  DbTables: strings,

  /** `db count <table>`: the table, the database it was found in, and its rows. */
  DbCount: {
    type: 'object',
    required: ['table', 'database', 'count'],
    properties: { table: str, database: { enum: ['main', 'logs', 'mounts'] }, count: int },
  },

  /** `lock status`: the lock's assessment. */
  LockStatus,

  /** `lock clean` / `lock override`: what was found and whether it went. */
  LockRemoval,

  DbSchema: {
    anyOf: [
      {
        type: 'object',
        required: ['databases'],
        properties: { databases: { type: 'object', additionalProperties: strings } },
      },
      {
        type: 'object',
        required: ['database', 'table', 'columns', 'foreignKeys', 'indexes'],
        properties: { database: { enum: ['main', 'logs', 'mount'] }, table: str, columns: objects, foreignKeys: objects, indexes: objects },
      },
      {
        type: 'object',
        required: ['query', 'matches'],
        properties: {
          query: str,
          matches: {
            type: 'array',
            items: {
              type: 'object',
              required: ['database', 'table', 'tableMatch', 'columns'],
              properties: { database: str, table: str, tableMatch: bool, columns: strings },
            },
          },
        },
      },
    ],
  },

  /** `db find`: characters (with their vault aliases), chats or projects. */
  DbFindRows: { type: 'array', items: { ...idRow, properties: { id: str, aliases: strings } } },

  DbMessages: {
    type: 'object',
    required: ['chat', 'total', 'returned', 'messages'],
    properties: {
      chat: idRow,
      total: int,
      returned: int,
      messages: {
        type: 'array',
        items: {
          type: 'object',
          required: ['id', 'createdAt', 'role', 'type', 'content'],
          properties: { id: str, createdAt: str, role: strOrNull, type: strOrNull, systemSender: strOrNull, participantId: strOrNull, content: strOrNull },
        },
      },
    },
  },

  DbLogRows: {
    type: 'array',
    items: {
      type: 'object',
      required: ['id', 'createdAt', 'type'],
      properties: { id: str, createdAt: str, type: strOrNull, provider: strOrNull, modelName: strOrNull, durationMs: { type: ['number', 'null'] } },
    },
  },

  /** `db message`: the chat_messages row, its text columns decoded. */
  DbMessage: { type: 'object', required: ['id', 'chatId'], properties: { id: str, chatId: str, content: strOrNull } },

  /** `db log`: the llm_logs row, request and response decoded. */
  DbLog: { type: 'object', required: ['id'], properties: { id: str, request: strOrNull, response: strOrNull } },

  DbMemories: {
    type: 'object',
    required: ['holder', 'total', 'returned', 'memories'],
    properties: {
      holder: { type: 'object', required: ['id', 'name'], properties: { id: str, name: str } },
      total: int,
      returned: int,
      memories: {
        type: 'array',
        items: {
          type: 'object',
          required: ['id', 'createdAt', 'source', 'tier'],
          properties: { id: str, createdAt: str, source: strOrNull, tier: { enum: ['hot', 'cold'] }, summary: strOrNull },
        },
      },
    },
  },

  DbCharacterStatus: {
    type: 'object',
    required: ['totalScanned', 'returned', 'counts', 'characters'],
    properties: {
      totalScanned: int,
      returned: int,
      counts: {
        type: 'object',
        required: ['ok', 'diverged', 'missingFiles', 'noVault', 'empty', 'physIncomplete'],
        properties: { ok: int, diverged: int, missingFiles: int, noVault: int, empty: int, physIncomplete: int },
      },
      characters: {
        type: 'array',
        items: {
          type: 'object',
          required: ['id', 'name', 'vault', 'diverged', 'issue'],
          properties: {
            id: str,
            name: str,
            vault: { enum: ['present', 'missing'] },
            diverged: strings,
            missingSingleFiles: strings,
            issue: strOrNull,
          },
        },
      },
    },
  },

  DbCharacterArchives: {
    type: 'object',
    required: ['archivedCharacters', 'bundles', 'looseBundles', 'missingBundles'],
    properties: {
      archivedCharacters: objects,
      /** From the `bundle.json` sidecars under `files/`: { id, originalFilename, storageKey, size, createdAt }. */
      bundles: objects,
      looseBundles: objects,
      /** `archiveFileId`s an archived character holds with no readable sidecar. */
      missingBundles: strings,
    },
  },

  /** `characters archive` / `rehydrate`: the running server's answer, as it gave it (or the preview). */
  DbServerAnswer: { type: 'object' },

  DbCharacterExport: {
    type: 'object',
    required: ['character', 'path', 'bytes', 'source'],
    properties: {
      character: { type: 'object', required: ['id', 'name'], properties: { id: str, name: strOrNull } },
      path: str,
      bytes: int,
      source: { enum: ['archive', 'server'] },
    },
  },

  DbOptimize: {
    type: 'object',
    required: ['results'],
    properties: {
      results: {
        type: 'array',
        items: {
          type: 'object',
          required: ['target', 'skipped'],
          properties: { target: str, skipped: bool, reason: str, sizeBefore: int, sizeAfter: int, steps: objects },
        },
      },
    },
  },

  DbBackup: {
    type: 'object',
    required: ['destDir', 'results', 'summary'],
    properties: {
      destDir: str,
      results: {
        type: 'array',
        items: { type: 'object', required: ['target', 'source', 'ok'], properties: { target: str, source: str, ok: bool, dest: str, error: str } },
      },
      summary: { type: 'object', required: ['ok', 'total', 'totalBytes'], properties: { ok: int, total: int, totalBytes: int } },
    },
  },

  /** `db backups`: every backup in <data>/backups, oldest first, and the version that opened it. */
  DbBackups: {
    type: 'object',
    required: ['backupsDir', 'cliVersion', 'backups'],
    properties: {
      backupsDir: str,
      cliVersion: str,
      backups: {
        type: 'array',
        items: {
          type: 'object',
          required: ['file', 'database', 'kind', 'takenAt', 'clock', 'bytes', 'inCloud', 'set', 'readable', 'openedBy', 'atLeast', 'basis', 'newerThanCli'],
          properties: {
            file: str,
            database: { enum: ['main', 'llm-logs', 'mount-index'] },
            kind: { enum: ['startup', 'snapshot'] },
            takenAt: str,
            clock: { enum: ['local', 'utc'] },
            bytes: int,
            inCloud: bool,
            set: strOrNull,
            encrypted: { type: ['boolean', 'null'] },
            readable: bool,
            reason: strOrNull,
            stamp: strOrNull,
            latestMigration: { type: ['object', 'null'], properties: { version: str, at: str } },
            createdBy: strOrNull,
            migrationsRecorded: intOrNull,
            pending: intOrNull,
            openedBy: strOrNull,
            atLeast: strOrNull,
            basis: { enum: ['stamp', 'migrations', 'none'] },
            newerThanCli: bool,
          },
        },
      },
    },
  },

  /** `db integrity`: the report (on failure it is error.details instead). */
  DbIntegrity: { type: 'object', required: ['results'], properties: { results: { type: 'array', items: integrityResult } } },
};
