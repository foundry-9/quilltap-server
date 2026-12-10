'use strict';

/** Output schemas for the plugins commands (see ../schemas.js). */

const str = { type: 'string' };
const strOrNull = { type: ['string', 'null'] };
const strings = { type: 'array', items: str };

/** One finding of a plugin check. */
const problem = {
  type: 'object',
  required: ['code', 'path', 'message'],
  properties: { code: str, path: strOrNull, message: str },
};
const problems = { type: 'array', items: problem };

/** What a running server said when it was asked to reload its plugins. */
const reload = {
  type: 'object',
  required: ['state', 'url', 'plugin', 'errors', 'message'],
  properties: {
    state: { enum: ['reloaded', 'not-running', 'failed'] },
    url: strOrNull,
    plugin: { type: ['object', 'null'] },
    errors: strings,
    message: strOrNull,
  },
};

const bool = { type: 'boolean' };
const boolOrNull = { type: ['boolean', 'null'] };

/** One update the server's check judged (`plugins check`, `plugins ls`'s update). */
const judged = {
  type: 'object',
  required: ['name', 'current', 'latest', 'breaking', 'status', 'newest', 'why'],
  additionalProperties: false,
  properties: {
    name: str,
    current: strOrNull,
    latest: strOrNull,
    breaking: boolOrNull,
    status: { enum: ['update', 'no-update', 'check-failed', 'needs-newer-quilltap', 'built-for-older-contract'] },
    newest: strOrNull,
    why: strOrNull,
  },
};

/** One planned upgrade. */
const step = {
  name: str,
  from: strOrNull,
  to: str,
  breaking: bool,
  downgrade: bool,
};
const stepRequired = ['name', 'from', 'to', 'breaking', 'downgrade'];
const skipped = {
  type: 'array',
  items: { type: 'object', required: ['name', 'reason'], additionalProperties: false, properties: { name: str, reason: str } },
};

module.exports = {
  PluginList: {
    type: 'array',
    items: {
      type: 'object',
      required: [
        'name', 'title', 'packageName', 'version', 'source', 'enabled', 'state', 'reason',
        'contract', 'capabilities', 'registryErrors', 'update',
      ],
      additionalProperties: false,
      properties: {
        name: str,
        title: strOrNull,
        packageName: strOrNull,
        version: strOrNull,
        source: strOrNull,
        enabled: boolOrNull,
        state: { enum: ['loaded', 'off', 'failed', 'refused'] },
        reason: strOrNull,
        contract: { type: ['integer', 'null'] },
        capabilities: strings,
        registryErrors: strings,
        update: { anyOf: [{ type: 'null' }, judged] },
      },
    },
  },
  PluginUpdateCheck: {
    type: 'object',
    required: ['checkedAt', 'available', 'plugins'],
    additionalProperties: false,
    properties: {
      checkedAt: str,
      available: { type: 'integer' },
      plugins: { type: 'array', items: judged },
    },
  },
  PluginUpgrade: {
    type: 'object',
    required: ['plugins', 'skipped', 'upgraded', 'failed'],
    properties: {
      plugins: {
        type: 'array',
        items: {
          type: 'object',
          required: [...stepRequired, 'state', 'installed', 'error', 'loadedVersion', 'nowState'],
          additionalProperties: false,
          properties: {
            ...step,
            state: { enum: ['upgraded', 'failed'] },
            installed: strOrNull,
            error: strOrNull,
            loadedVersion: strOrNull,
            nowState: { anyOf: [{ type: 'null' }, { enum: ['loaded', 'off', 'failed', 'refused'] }] },
          },
        },
      },
      skipped,
      upgraded: { type: 'integer' },
      failed: { type: 'integer' },
    },
  },
  PluginCreated: {
    type: 'object',
    required: ['kind', 'name', 'dir', 'files'],
    properties: { kind: str, name: str, dir: str, files: strings },
  },
  PluginValidation: {
    type: 'object',
    required: [
      'dir', 'name', 'version', 'main', 'capabilities', 'contract', 'sdkVersion', 'sdk',
      'permissions', 'tools', 'output', 'errors', 'warnings', 'valid',
    ],
    properties: {
      dir: str,
      name: strOrNull,
      version: strOrNull,
      main: strOrNull,
      capabilities: strings,
      contract: { type: ['integer', 'null'] },
      sdkVersion: strOrNull,
      sdk: {
        anyOf: [
          { type: 'null' },
          {
            type: 'object',
            required: ['source', 'path', 'version'],
            properties: { source: { enum: ['checkout', 'node-modules'] }, path: str, version: str },
          },
        ],
      },
      permissions: { type: ['object', 'null'] },
      tools: {
        type: 'array',
        items: { type: 'object', required: ['name', 'effect'], properties: { name: str, effect: strOrNull } },
      },
      output: strings,
      errors: problems,
      warnings: problems,
      valid: { type: 'boolean' },
    },
  },
  PluginLinked: {
    type: 'object',
    required: ['name', 'dir', 'link', 'instance', 'replaces', 'alreadyLinked', 'replaced', 'reload', 'warnings'],
    properties: {
      name: str,
      dir: str,
      link: str,
      instance: str,
      replaces: strOrNull,
      alreadyLinked: { type: 'boolean' },
      replaced: { type: 'boolean' },
      reload,
      warnings: problems,
    },
  },
  PluginUnlinked: {
    type: 'object',
    required: ['name', 'link', 'target', 'instance', 'reload'],
    properties: { name: str, link: str, target: str, instance: str, reload },
  },
};
