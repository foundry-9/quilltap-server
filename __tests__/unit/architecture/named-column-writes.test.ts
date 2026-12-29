/**
 * An update writes the columns its caller named, never the row it read. The
 * behavior is held by `named-column-updates.integration.test.ts`, which walks
 * the repositories; this fence refuses a new writer, outside `_update`, that
 * hands a validated or merged row to `$set`.
 */

import { defineFence } from '../../helpers/fence'

defineFence({
  name: 'whole-row writes',
  door: '`_update` in base.repository.ts, or `namedColumns(validated, patch)` in stored-row.ts for a table without a repository of its own',
  roots: ['lib/database/repositories'],
  sees: [
    'lib/database/repositories/base.repository.ts',
    'lib/database/repositories/chats-messages.ops.ts',
    'lib/database/repositories/connection-profiles.repository.ts',
  ],
  find: /\$set\s*:\s*(?:\{\s*\.\.\.\s*)?(?:this\.toPersistedRow\s*\(\s*)?(?:validated|merged|existing|stored|current|entity|row|updated)\b(?!\s*[.(])/g,
  catches: [
    'await collection.updateOne({ id }, { $set: validated })',
    'await collection.updateOne({ id }, { $set: { ...existing, title } })',
    'await collection.updateOne({ id }, { $set: this.toPersistedRow(validated) })',
  ],
  passes: [
    'await collection.updateOne({ id }, { $set: namedColumns(validated, patch) })',
    'await collection.updateOne({ id }, { $set: { ...updateData, updatedAt: now } })',
    'await collection.updateOne({ id }, { $set: { embedding: updated.embedding } })',
  ],
})
