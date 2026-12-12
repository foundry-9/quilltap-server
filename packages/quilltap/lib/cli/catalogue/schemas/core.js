'use strict';

/** Output schemas for help and commands (see ../schemas.js). */

module.exports = {
  HelpText: {
    type: 'object',
    required: ['text'],
    properties: { text: { type: 'string' } },
  },
  Catalogue: {
    type: 'object',
    required: ['version', 'globalFlags', 'exitCodes', 'commands'],
    properties: {
      version: { type: 'string' },
      globalFlags: { type: 'array', items: { type: 'object', required: ['name', 'type', 'summary'] } },
      exitCodes: {
        type: 'array',
        items: {
          type: 'object',
          required: ['exit', 'meaning', 'codes'],
          properties: { exit: { type: 'integer' }, meaning: { type: 'string' }, codes: { type: 'array', items: { type: 'string' } } },
        },
      },
      commands: {
        type: 'array',
        items: {
          type: 'object',
          required: ['name', 'summary', 'args', 'flags', 'runnable'],
          properties: {
            name: { type: 'string' },
            summary: { type: 'string' },
            effect: { type: ['string', 'null'] },
            runnable: { type: 'boolean' },
            list: { type: 'boolean' },
            output: { type: ['string', 'null'] },
          },
        },
      },
      schemas: { type: 'object' },
    },
  },
};
