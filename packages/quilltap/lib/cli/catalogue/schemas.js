'use strict';

/**
 * The output schemas: one small JSON Schema per `output` name a catalogue
 * entry gives, describing its `data` in the --json envelope (spec 4.17 CLI
 * surface, §5.3). `quilltap commands --json` carries them, and
 * output-schemas.integration.test.js checks each read command's `data`
 * against its schema on a fixture instance. One file per namespace under
 * schemas/, as the catalogue has; a name is defined once.
 *
 * The schemas use a small subset of JSON Schema: type, properties, required,
 * additionalProperties, items, enum, const, anyOf.
 */

const PARTS = [
  require('./schemas/core'),
  require('./schemas/status'),
  require('./schemas/instances'),
  require('./schemas/tools-ops'),
  require('./schemas/tools-dev'),
  require('./schemas/db'),
  require('./schemas/docs'),
  require('./schemas/memories'),
  require('./schemas/chats'),
  require('./schemas/characters'),
  require('./schemas/instance-data'),
  require('./schemas/themes'),
  require('./schemas/plugins'),
];

/**
 * The outputs of the commands that can need --write (spec §5.5). With
 * --dry-run their `data` is the preview, marked `dryRun: true`, so each of
 * these schemas also accepts that.
 */
const DRY_RUN_OUTPUTS = [
  'DbSql', 'DbOptimize', 'LockRemoval', 'MaintenanceRun', 'RestoreKey', 'DbServerAnswer',
  'StoreWrite', 'StoreDelete', 'StoreFileOp', 'StoreRmdir', 'MemoryValidate', 'MemoryKeystone', 'PluginLinked',
  'PluginUpgrade', 'RelinkFromBackup',
];

const DRY_RUN = {
  type: 'object',
  required: ['dryRun'],
  properties: { dryRun: { const: true } },
};

let cached = null;

/** Every schema, by name. */
function loadSchemas() {
  if (cached) return cached;
  const all = {};
  for (const part of PARTS) {
    for (const [name, schema] of Object.entries(part)) {
      if (all[name]) throw new Error(`schemas: "${name}" is defined twice`);
      all[name] = schema;
    }
  }
  for (const name of DRY_RUN_OUTPUTS) {
    if (!all[name]) throw new Error(`schemas: no "${name}" to take a dry run`);
    all[name] = { anyOf: [all[name], DRY_RUN] };
  }
  cached = Object.freeze(all);
  return cached;
}

module.exports = { loadSchemas };
