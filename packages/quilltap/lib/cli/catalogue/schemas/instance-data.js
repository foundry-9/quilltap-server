'use strict';

/**
 * Output schemas for `quilltap settings`, `jobs` and `profiles` (see
 * ../schemas.js), and for the catalogued follow-ups that are not available
 * yet.
 */

const str = { type: 'string' };
const strOrNull = { type: ['string', 'null'] };
const int = { type: 'integer' };
const intOrNull = { type: ['integer', 'null'] };
const bool = { type: 'boolean' };

const setting = {
  type: 'object',
  required: ['key', 'value', 'source'],
  additionalProperties: false,
  // value: any JSON value, as stored. It must still be named here, or
  // additionalProperties refuses it.
  properties: { key: str, value: {}, source: { enum: ['instance_settings'] } },
};

const jobRow = {
  type: 'object',
  required: ['id', 'type', 'status', 'attempts', 'maxAttempts', 'lastError', 'createdAt', 'completedAt'],
  additionalProperties: false,
  properties: {
    id: str,
    type: str,
    status: str,
    attempts: int,
    maxAttempts: intOrNull,
    lastError: strOrNull,
    createdAt: str,
    completedAt: strOrNull,
  },
};

module.exports = {
  /** `settings get`: every setting, or with a key that one. */
  SettingsGet: { anyOf: [{ type: 'array', items: setting }, setting] },

  /** `jobs ls`: one row per job, newest first. */
  JobList: { type: 'array', items: jobRow },

  /** `jobs show`: the whole row, its payload parsed. */
  JobShow: {
    type: 'object',
    required: ['id', 'type', 'status', 'payload', 'createdAt'],
    properties: { id: str, type: str, status: str, createdAt: str },
  },

  /** `profiles ls`: one row per profile of each kind. */
  ProfileList: {
    type: 'array',
    items: {
      type: 'object',
      required: ['id', 'kind', 'name', 'provider', 'modelName', 'isDefault', 'hasKey'],
      additionalProperties: false,
      properties: {
        id: str,
        kind: { enum: ['chat', 'image', 'embedding'] },
        name: str,
        provider: str,
        modelName: str,
        isDefault: bool,
        hasKey: bool,
      },
    },
  },

  /** A catalogued follow-up that refuses (NOT_AVAILABLE): it never has data. */
  NotAvailable: { type: 'null' },
};
