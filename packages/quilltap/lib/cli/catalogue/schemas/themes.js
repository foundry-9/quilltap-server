'use strict';

/** Output schemas for the themes commands (see ../schemas.js). */

const str = { type: 'string' };
const strOrNull = { type: ['string', 'null'] };
const strings = { type: 'array', items: str };
/** A version as a registry or an index may give it. */
const version = { type: ['string', 'number', 'null'] };

/** A validation report: the theme engine's result, every field present. */
const validationProps = {
  valid: { type: 'boolean' },
  refused: { type: 'boolean' },
  manifest: { type: ['object', 'null'] },
  fileCount: { type: 'integer' },
  totalSize: { type: 'integer' },
  errors: strings,
  warnings: strings,
};

/** A registry source as sources.json holds it. */
const registry = {
  type: 'object',
  required: ['name', 'url', 'enabled', 'publicKey', 'lastFetched'],
  properties: {
    name: str,
    url: str,
    enabled: { type: 'boolean' },
    publicKey: strOrNull,
    lastFetched: strOrNull,
  },
};

module.exports = {
  ThemeList: {
    type: 'array',
    items: {
      type: 'object',
      required: ['id', 'name', 'version', 'source', 'installedAt', 'description'],
      properties: {
        id: str,
        name: str,
        version,
        source: str,
        installedAt: strOrNull,
        description: str,
      },
    },
  },
  ThemeValidation: {
    type: 'object',
    required: ['path', ...Object.keys(validationProps)],
    properties: { path: str, ...validationProps },
  },
  ThemeInstalled: {
    type: 'object',
    required: ['id', 'name', 'version', 'path', 'warnings'],
    properties: { id: str, name: str, version: str, path: str, warnings: strings },
  },
  ThemeUninstalled: {
    type: 'object',
    required: ['id', 'path'],
    properties: { id: str, path: str },
  },
  ThemeExported: {
    type: 'object',
    required: ['id', 'output'],
    properties: { id: str, output: str },
  },
  ThemeCreated: {
    type: 'object',
    required: ['id', 'name', 'dir', 'files'],
    properties: { id: str, name: str, dir: str, files: strings },
  },
  ThemeSearchResults: {
    type: 'array',
    items: {
      type: 'object',
      required: ['registry'],
      properties: {
        id: str,
        name: str,
        version,
        description: str,
        registry: str,
      },
    },
  },
  ThemeUpdates: {
    type: 'object',
    required: ['updates'],
    properties: {
      updates: {
        type: 'array',
        items: {
          type: 'object',
          required: ['id', 'name', 'from', 'to', 'registry', 'status', 'error'],
          properties: {
            id: str,
            name: str,
            from: version,
            to: version,
            registry: str,
            status: { enum: ['updated', 'skipped', 'failed'] },
            error: strOrNull,
          },
        },
      },
    },
  },
  ThemeRegistryList: { type: 'array', items: registry },
  ThemeRegistry: registry,
  ThemeRegistryRefresh: {
    type: 'array',
    items: {
      type: 'object',
      required: ['name', 'url', 'ok', 'themeCount', 'error'],
      properties: {
        name: str,
        url: str,
        ok: { type: 'boolean' },
        themeCount: { type: ['integer', 'null'] },
        error: strOrNull,
      },
    },
  },
  ThemeRegistryKeys: {
    type: 'object',
    required: ['publicKey', 'privateKey', 'publicKeyPath', 'privateKeyPath'],
    properties: {
      publicKey: str,
      privateKey: strOrNull,
      publicKeyPath: strOrNull,
      privateKeyPath: strOrNull,
    },
  },
  ThemeRegistrySignature: {
    type: 'object',
    required: ['dir', 'fileCount', 'signaturePath', 'signedAt'],
    properties: { dir: str, fileCount: { type: 'integer' }, signaturePath: str, signedAt: str },
  },
};
