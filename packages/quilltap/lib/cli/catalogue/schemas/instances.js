'use strict';

/** Output schemas for the instances commands (see ../schemas.js). */

const name = { type: 'string' };

module.exports = {
  InstanceList: {
    type: 'array',
    items: {
      type: 'object',
      required: ['name', 'path', 'expandedPath', 'hasPassphrase', 'isDefault'],
      properties: {
        name,
        path: { type: 'string' },
        expandedPath: { type: 'string' },
        hasPassphrase: { type: 'boolean' },
        isDefault: { type: 'boolean' },
      },
    },
  },
  InstanceShow: {
    type: 'object',
    required: ['name', 'path', 'hasPassphrase', 'dataDir', 'dataDirExists', 'dbkeyPresent', 'mainDbPresent'],
    properties: {
      name,
      path: { type: 'string' },
      hasPassphrase: { type: 'boolean' },
      dataDir: { type: 'string' },
      dataDirExists: { type: 'boolean' },
      dbkeyPresent: { type: 'boolean' },
      mainDbPresent: { type: 'boolean' },
    },
  },
  InstancesPath: { type: 'object', required: ['path'], properties: { path: { type: 'string' } } },
  InstanceAdded: {
    type: 'object',
    required: ['name', 'path', 'passphraseRecorded'],
    properties: { name, path: { type: 'string' }, passphraseRecorded: { type: 'boolean' } },
  },
  InstanceRemoved: { type: 'object', required: ['name', 'wasDefault'], properties: { name, wasDefault: { type: 'boolean' } } },
  InstancePassphrase: {
    type: 'object',
    required: ['name', 'passphrase'],
    properties: { name, passphrase: { enum: ['cleared', 'unchanged', 'set'] } },
  },
  DefaultInstance: { type: 'object', required: ['defaultInstance'], properties: { defaultInstance: { type: ['string', 'null'] } } },
  InstanceRenamed: { type: 'object', required: ['oldName', 'newName'], properties: { oldName: name, newName: name } },
};
