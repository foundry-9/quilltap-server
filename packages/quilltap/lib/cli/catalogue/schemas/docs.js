'use strict';

/** Output schemas for the docs commands (see ../schemas.js). */

const str = { type: 'string' };
const strOrNull = { type: ['string', 'null'] };
const int = { type: 'integer' };
const intOrNull = { type: ['integer', 'null'] };
const storeRef = {
  type: 'object',
  required: ['id', 'name'],
  properties: { id: str, name: str },
};
// A Buffer in --json: `{ blob: { bytes } }`, with `base64` or `hex` under --blobs.
const blob = {
  type: 'object',
  required: ['blob'],
  properties: {
    blob: {
      type: 'object',
      required: ['bytes'],
      properties: { bytes: int, base64: str, hex: str },
    },
  },
};
// A server's answer, passed through as it came.
const serverAnswer = { type: ['object', 'null'] };

const storeRow = {
  type: 'object',
  required: ['id', 'name', 'mountType', 'enabled'],
  properties: {
    id: str,
    name: str,
    mountType: str,
    storeType: strOrNull,
    basePath: strOrNull,
    enabled: int,
    fileCount: intOrNull,
    chunkCount: intOrNull,
    totalSizeBytes: intOrNull,
    scanStatus: strOrNull,
  },
};

const lsFolder = {
  type: 'object',
  required: ['type', 'name', 'path', 'uri'],
  properties: { type: { const: 'folder' }, name: str, path: str, uri: str, createdAt: strOrNull, updatedAt: strOrNull },
};
const lsFile = {
  type: 'object',
  required: ['type', 'name', 'relativePath', 'uri', 'fileType', 'linkCount', 'textRepresentation', 'embedding', 'links'],
  properties: {
    type: { const: 'file' },
    name: str,
    relativePath: str,
    uri: str,
    fileType: str,
    source: strOrNull,
    fileSizeBytes: intOrNull,
    sha256: strOrNull,
    lastModified: strOrNull,
    linkCount: int,
    textRepresentation: {
      type: 'object',
      required: ['kind', 'hasExtractedText'],
      properties: { kind: { enum: ['inline', 'extracted'] }, extractionStatus: strOrNull, hasExtractedText: { type: 'boolean' } },
    },
    embedding: {
      type: 'object',
      required: ['chunkCount', 'embeddedChunkCount', 'fullyEmbedded'],
      properties: { chunkCount: int, embeddedChunkCount: int, fullyEmbedded: { type: 'boolean' } },
    },
    links: {
      type: 'array',
      items: {
        type: 'object',
        required: ['mountPointId', 'mountName', 'relativePath'],
        properties: { mountPointId: str, mountName: str, relativePath: str },
      },
    },
  },
};

// A tree node; `children` holds more of the same (the schema subset has no $ref).
const treeNode = {
  type: 'object',
  required: ['name', 'type'],
  properties: {
    name: str,
    type: { enum: ['folder', 'file'] },
    path: str,
    relativePath: str,
    uri: str,
    size: int,
    chunkCount: int,
    children: { type: 'array', items: { type: 'object', required: ['name', 'type'] } },
  },
};

const findRow = {
  type: 'object',
  required: ['mount', 'kind', 'relativePath', 'uri'],
  properties: {
    mount: storeRef,
    kind: { enum: ['file', 'folder'] },
    relativePath: str,
    uri: str,
    size: intOrNull,
    fileType: strOrNull,
    name: strOrNull,
    lastModified: strOrNull,
    updatedAt: strOrNull,
  },
};

const grepText = {
  type: 'object',
  required: ['pattern', 'results'],
  properties: {
    pattern: str,
    results: {
      type: 'array',
      items: {
        type: 'object',
        required: ['mount', 'relativePath', 'uri', 'matches'],
        properties: {
          mount: storeRef,
          relativePath: str,
          uri: str,
          matches: {
            type: 'array',
            items: { type: 'object', required: ['line', 'snippet'], properties: { line: int, snippet: str } },
          },
        },
      },
    },
  },
};
// `grep --semantic`: the server's answer.
const grepSemantic = {
  type: 'object',
  required: ['results'],
  properties: {
    results: { type: 'array', items: { type: 'object' } },
    count: int,
    query: str,
    embeddingModel: strOrNull,
    embeddingDimensions: intOrNull,
    // Only when something could not be read, and so was not searched.
    unreadStores: int,
    vaultsUnread: { type: 'boolean' },
  },
};

const extractionRow = {
  type: 'object',
  required: ['relativePath'],
  properties: { relativePath: str, updatedAt: strOrNull, extractionStatus: strOrNull, extractionError: strOrNull },
};

module.exports = {
  // `--names-only` (completion) returns the bare names.
  StoreList: { anyOf: [{ type: 'array', items: storeRow }, { type: 'array', items: str }] },
  StoreShow: {
    type: 'object',
    required: ['id', 'name', 'mountType', 'filesActual', 'chunksActual', 'blobsActual', 'documentsActual'],
    properties: {
      id: str,
      name: str,
      mountType: str,
      filesActual: int,
      chunksActual: int,
      blobsActual: int,
      documentsActual: int,
    },
  },
  StoreFiles: {
    type: 'array',
    items: {
      type: 'object',
      required: ['relativePath', 'fileType', 'uri'],
      properties: {
        relativePath: str,
        fileType: str,
        source: strOrNull,
        fileSizeBytes: intOrNull,
        chunkCount: intOrNull,
        conversionStatus: strOrNull,
        uri: str,
      },
    },
  },
  StoreLs: { type: 'array', items: { anyOf: [lsFolder, lsFile] } },
  StoreTree: treeNode,
  StoreRead: {
    type: 'object',
    required: ['store', 'path', 'encoding', 'content'],
    properties: {
      store: storeRef,
      path: str,
      fileType: str,
      source: str,
      rendered: { type: 'boolean' },
      encoding: { enum: ['utf8', 'binary', 'base64'] },
      notUtf8: { type: 'boolean' },
      content: { anyOf: [str, blob] },
    },
  },
  StoreExport: {
    type: 'object',
    required: ['store', 'outputDir', 'files', 'bytes', 'skipped'],
    properties: {
      store: storeRef,
      outputDir: str,
      files: int,
      bytes: int,
      skipped: {
        type: 'array',
        items: { type: 'object', required: ['path', 'reason'], properties: { path: str, reason: str } },
      },
    },
  },
  StoreFind: {
    type: 'object',
    required: ['pattern', 'type', 'results'],
    properties: { pattern: str, type: { enum: ['file', 'folder'] }, results: { type: 'array', items: findRow } },
  },
  StoreWhich: {
    type: 'object',
    required: ['sha256', 'source', 'matches'],
    properties: {
      sha256: str,
      source: { enum: ['file', 'hash'] },
      matches: {
        type: 'array',
        items: {
          type: 'object',
          required: ['linkId', 'mount', 'relativePath', 'uri', 'size', 'filed'],
          properties: {
            linkId: str,
            mount: storeRef,
            relativePath: str,
            uri: str,
            size: int,
            fileType: strOrNull,
            filed: { type: 'boolean' },
            category: strOrNull,
            createdAt: strOrNull,
          },
        },
      },
    },
  },
  StoreGrep: { anyOf: [grepText, grepSemantic] },
  StoreStatus: {
    type: 'object',
    required: ['mounts'],
    properties: {
      mounts: {
        type: 'array',
        items: {
          type: 'object',
          required: ['mount', 'files', 'chunks', 'oldestPendingExtractions', 'oldestFailedExtractions'],
          properties: {
            mount: {
              type: 'object',
              required: ['id', 'name', 'mountType'],
              properties: { id: str, name: str, mountType: str, basePath: strOrNull },
            },
            files: {
              type: 'object',
              required: ['text-native', 'extracted', 'extraction-pending', 'extraction-failed', 'extraction-skipped', 'extraction-none', 'non-text-total'],
              additionalProperties: int,
            },
            chunks: {
              type: 'object',
              required: ['total', 'embedded', 'embedding-pending'],
              additionalProperties: int,
            },
            oldestPendingExtractions: { type: 'array', items: extractionRow },
            oldestFailedExtractions: { type: 'array', items: extractionRow },
          },
        },
      },
    },
  },
  DockerMountPlan: {
    type: 'object',
    required: ['binds', 'skipped', 'warnings', 'unsupported'],
    properties: {
      binds: {
        type: 'array',
        items: {
          type: 'object',
          required: ['hostPath', 'containerPath', 'stores'],
          properties: { hostPath: str, containerPath: str, stores: { type: 'array', items: str } },
        },
      },
      skipped: {
        type: 'array',
        items: {
          type: 'object',
          required: ['hostPath', 'stores', 'reason'],
          properties: { hostPath: str, stores: { type: 'array', items: str }, reason: str },
        },
      },
      warnings: { type: 'array', items: str },
      unsupported: { type: 'boolean' },
    },
  },
  // The write commands return the server's answer (unwrapped from its `data`
  // where the old --json did), as their --json printed before.
  StoreScan: serverAnswer,
  StoreReindex: serverAnswer,
  StoreEmbed: {
    type: 'object',
    properties: { queued: int, skipped: int, jobs: { type: 'array' }, waited: { type: 'boolean' }, completed: int, failed: int },
  },
  StoreWrite: {
    type: 'object',
    required: ['sha256', 'sourceSha256', 'transcoded'],
    properties: { sha256: str, sourceSha256: str, transcoded: { type: 'boolean' }, converted: { type: 'boolean' }, sizeBytes: int },
  },
  StoreDelete: { type: 'object', required: ['deleted'], properties: { deleted: { type: 'boolean' }, path: str } },
  StoreMkdir: serverAnswer,
  StoreFileOp: {
    type: 'object',
    required: ['sourceSha256', 'destSha256'],
    properties: { sourcePath: str, destPath: str, sourceSha256: str, destSha256: str, converted: { type: 'boolean' }, strategy: str, sizeBytes: int },
  },
  StoreLink: serverAnswer,
  StoreRmdir: serverAnswer,
  StoreMvdir: serverAnswer,
};
