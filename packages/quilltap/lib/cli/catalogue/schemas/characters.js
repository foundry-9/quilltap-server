'use strict';

/** Output schemas for `quilltap characters ls | show` (see ../schemas.js). */

const str = { type: 'string' };
const strOrNull = { type: ['string', 'null'] };
const int = { type: 'integer' };
const bool = { type: 'boolean' };
const strings = { type: 'array', items: str };

const vault = {
  type: 'object',
  required: ['storeId', 'storeName'],
  additionalProperties: false,
  properties: { storeId: str, storeName: strOrNull },
};

module.exports = {
  /** `characters ls`: one row per character, by name. */
  CharacterList: {
    type: 'array',
    items: {
      type: 'object',
      required: ['id', 'name', 'aliases', 'controlledBy', 'archived'],
      additionalProperties: false,
      properties: { id: str, name: str, aliases: strings, controlledBy: str, archived: bool },
    },
  },

  /** `characters show`: the character, or with --vault its vault store. */
  CharacterShow: {
    anyOf: [
      {
        type: 'object',
        required: ['id', 'name', 'aliases', 'pronouns', 'controlledBy', 'archived', 'defaultConnectionProfile', 'vault', 'chats', 'memories'],
        additionalProperties: false,
        properties: {
          id: str,
          name: str,
          aliases: strings,
          // As the vault's properties.json holds it: { subject, object, possessive }, or null.
          pronouns: { type: ['object', 'string', 'null'] },
          controlledBy: str,
          archived: bool,
          defaultConnectionProfile: {
            anyOf: [{ type: 'null' }, { type: 'object', required: ['id', 'name'], properties: { id: str, name: strOrNull } }],
          },
          vault: { anyOf: [{ type: 'null' }, vault] },
          chats: { type: 'object', required: ['count', 'lastAt'], properties: { count: int, lastAt: strOrNull } },
          memories: { type: 'object', required: ['count'], properties: { count: int } },
        },
      },
      vault,
    ],
  },
};
