/**
 * A caption is written by `writeCaption` (`lib/mount-index/link-caption.ts`), which
 * changes the album record with it (S9.P5, L181). The repositories' own
 * `updateDescription`, or an `update` of the link that names `description`, leaves
 * the record with the old caption. A write of a file's bytes may bring its caption
 * along; that is `linkBlobContent`'s and not looked for here.
 */

import { defineFence } from '../../../helpers/fence'

defineFence({
  name: 'a caption written past its door',
  door: '`writeCaption` (`lib/mount-index/link-caption.ts`)',
  roots: ['lib', 'server'],
  sees: ['lib/mount-index/link-caption.ts', 'lib/mount-index/sync/apply-store.ts', 'lib/photos/auto-describe-attachment.ts'],
  find: [/\.updateDescription\(/g, /\bdocMountFileLinks\s*\.update\([^;]*?\bdescription\b/g],
  allowed: {
    'lib/backup/restore/stored-file-map.ts': { matches: 1, reason: 'gives a link with no caption the one of a retired files row, inside a restore' },
    'lib/startup/settle-legacy-file-references.ts': { matches: 1, reason: 'gives a link with no caption the one of a retired files row, once, at start-up' },
    'lib/mount-index/link-caption.ts': { matches: 2, reason: 'the door itself, for a blob and for a link without one' },
    'lib/photos/auto-describe-attachment.ts': { matches: 2, reason: 'runs in the job child too, and writes only to links with no caption and no text, so there is no record to change' },
  },
  catches: [
    'await repos.docMountBlobs.updateDescription(blob.id, text, link.id);',
    'await repos.docMountFileLinks.updateDescription(link.id, link.fileId, text);',
    'await repos.docMountFileLinks.update(link.id, {\n  description,\n  descriptionUpdatedAt: now,\n});',
  ],
  passes: [
    'await writeCaption(target, description, repos);',
    'await repos.docMountFileLinks.update(link.id, { plainTextLength });',
  ],
})
