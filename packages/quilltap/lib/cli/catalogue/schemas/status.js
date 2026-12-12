'use strict';

/** Output schemas for `status` and `doctor` (see ../schemas.js). */

const str = { type: 'string' };
const strOrNull = { type: ['string', 'null'] };
const intOrNull = { type: ['integer', 'null'] };
const boolOrNull = { type: ['boolean', 'null'] };

module.exports = {
  /** `status`: the instance, its lock, the server found for it (or null), and the CLI. */
  InstanceStatus: {
    type: 'object',
    required: ['instance', 'lock', 'server', 'cli'],
    properties: {
      instance: {
        type: 'object',
        required: ['name', 'dataDir', 'source'],
        properties: { name: strOrNull, dataDir: str, source: str },
      },
      lock: {
        type: 'object',
        required: ['state', 'pid', 'port', 'startedAt', 'heartbeatAgeSeconds', 'environment'],
        properties: {
          state: { enum: ['absent', 'corrupt', 'active', 'suspect', 'stale'] },
          pid: intOrNull,
          port: intOrNull,
          startedAt: strOrNull,
          heartbeatAgeSeconds: intOrNull,
          environment: strOrNull,
          reason: strOrNull,
        },
      },
      server: {
        anyOf: [
          { type: 'null' },
          {
            type: 'object',
            required: ['url', 'source', 'reachable', 'identity', 'version', 'uptimeSeconds'],
            properties: {
              url: str,
              source: { enum: ['server-url', 'environment', 'port', 'lock'] },
              reachable: { type: 'boolean' },
              identity: { enum: ['confirmed', 'unsupported', 'unchecked', 'wrong-instance', 'locked', null] },
              version: strOrNull,
              uptimeSeconds: intOrNull,
              ready: boolOrNull,
              locked: boolOrNull,
              problem: {
                anyOf: [
                  { type: 'null' },
                  { type: 'object', required: ['code', 'message'], properties: { code: str, message: str } },
                ],
              },
            },
          },
        ],
      },
      cli: { type: 'object', required: ['version'], properties: { version: str } },
    },
  },

  /** `doctor`: each check and the count of each outcome. */
  DoctorReport: {
    type: 'object',
    required: ['checks', 'summary'],
    properties: {
      checks: {
        type: 'array',
        items: {
          type: 'object',
          required: ['id', 'status', 'message', 'hint'],
          properties: {
            id: { enum: ['node', 'instance', 'native-driver', 'key', 'databases', 'lock', 'server', 'versions', 'migrations', 'cloud-files', 'disk'] },
            status: { enum: ['ok', 'info', 'warn', 'fail', 'skip'] },
            message: str,
            hint: strOrNull,
          },
        },
      },
      summary: {
        type: 'object',
        required: ['ok', 'info', 'warn', 'fail', 'skip'],
        properties: { ok: { type: 'integer' }, info: { type: 'integer' }, warn: { type: 'integer' }, fail: { type: 'integer' }, skip: { type: 'integer' } },
      },
    },
  },
};
