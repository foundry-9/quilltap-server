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

module.exports = {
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
