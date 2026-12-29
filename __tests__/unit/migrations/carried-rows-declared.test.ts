/**
 * A migration that changes rows a backup carries says what a file from before it
 * needs: a repair that a restore and an import run, or why there is none
 * (`carriedRows`, migrations/types.ts). Neither of them runs migrations, so
 * without an answer the fault comes back with every older file.
 *
 * Guards: migrations/scripts/, migrations/lib/row-repairs/
 */

import ts from 'typescript';

import { defineFence, type FenceFile, type Hit } from '../../helpers/fence';
import { compareVersions } from '@/lib/utils/semver';
import { ROW_REPAIRS } from '@/migrations/lib/row-repairs';
import { migrations } from '@/migrations/scripts';

/** Tables whose rows no backup has carried, or that a restore has never written. Any other table counts as carried. */
const NOT_CARRIED = new Set([
  'users',
  'api_keys',
  'background_jobs',
  'help_docs',
  'help_doc_chunks',
  'terminal_sessions',
  'storyteller_rounds',
  'migrations_state',
  'migrations_metadata',
]);

const UPDATE = /\bUPDATE\s+(?:OR\s+\w+\s+)?["`[]?(\$\{[^}]+\}|\w+)["`\]]?\s+(?:(?:AS\s+)?\w+\s+)?SET\b/g;

const updatesCarriedRows = (code: string): boolean =>
  [...code.matchAll(UPDATE)].some(([, table]) => table !== 'SET' && !NOT_CARRIED.has(table));

/** The shared modules that change carried rows for the scripts that import them. The second fence holds the list. */
const SHARED_UPDATES: Readonly<Record<string, string>> = {
  'migrations/lib/file-row-facts-sql.ts': 'writes the facts of file rows onto links',
  'migrations/lib/held-markdown-policy.ts': 'closes files by their own frontmatter',
  'migrations/lib/legacy-file-rows.ts': 'marks file rows and clears old portrait pointers',
  'migrations/lib/missing-folder-refs.ts': 'files links and folders by their path',
};

const importsAnUpdate = (file: FenceFile): boolean =>
  [...file.code.matchAll(/from\s+'\.\.\/lib\/([\w-]+)'/g)].some(([, name]) => `migrations/lib/${name}.ts` in SHARED_UPDATES);

/** Each migration a file defines, of the versions asked for, that does not answer. */
function silentMigrations(file: FenceFile, ofVersion: (version: string) => boolean = () => true): Hit[] {
  if (!updatesCarriedRows(file.code) && !importsAnUpdate(file)) return [];
  const hits: Hit[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isObjectLiteralExpression(node)) {
      // A factory passes a version on; the migration is where one is written out.
      const version = node.properties.flatMap((property) =>
        ts.isPropertyAssignment(property) && property.name.getText() === 'introducedInVersion' && ts.isStringLiteral(property.initializer)
          ? [property.initializer.text] : [])[0];
      if (version !== undefined && ofVersion(version) && !node.properties.some((property) => property.name?.getText() === 'carriedRows')) {
        hits.push({ line: file.ast().getLineAndCharacterOfPosition(node.getStart()).line + 1, text: 'a migration with no carriedRows' });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file.ast());
  return hits;
}

/**
 * The migrations from before the rule that nobody has judged yet (S14.P16). The
 * list only shrinks, and a migration of 5.1 or later cannot be on it.
 */
const NOT_YET_JUDGED: Readonly<Record<string, number>> = {
  'migrations/scripts/add-chat-concierge-mode.ts': 1,
  'migrations/scripts/add-chat-image-profile-field.ts': 1,
  'migrations/scripts/add-chat-message-missing-columns.ts': 1,
  'migrations/scripts/add-chat-message-reasoning-columns.ts': 1,
  'migrations/scripts/add-concierge-settings.ts': 1,
  'migrations/scripts/add-connection-profile-sort-index.ts': 1,
  'migrations/scripts/add-connection-profile-unique-name-index.ts': 1,
  'migrations/scripts/add-doc-mount-file-links.ts': 1,
  'migrations/scripts/add-doc-mount-file-policy-flags.ts': 1,
  'migrations/scripts/add-episode-extraction-watermark-v1.ts': 1,
  'migrations/scripts/add-episodic-memory-fields.ts': 1,
  'migrations/scripts/add-memory-gate-fields.ts': 1,
  'migrations/scripts/add-memory-superseded-at-v1.ts': 1,
  'migrations/scripts/add-memory-tiers-v1.ts': 1,
  'migrations/scripts/add-narration-delimiters-field.ts': 1,
  'migrations/scripts/add-profile-capability-fields-v1.ts': 1,
  'migrations/scripts/add-profile-fallback-fields.ts': 1,
  'migrations/scripts/add-profile-max-images-per-request-v1.ts': 1,
  'migrations/scripts/add-profile-multi-character-prefill-field.ts': 1,
  'migrations/scripts/add-profile-supports-image-upload-field.ts': 1,
  'migrations/scripts/add-profile-tool-result-verbatim-turns-v1.ts': 1,
  'migrations/scripts/add-profile-unique-name-indexes-v1.ts': 1,
  'migrations/scripts/add-project-official-mount-point.ts': 1,
  'migrations/scripts/align-about-character-id-v2.ts': 1,
  'migrations/scripts/align-about-character-id.ts': 1,
  'migrations/scripts/anchor-fictional-clock-base.ts': 1,
  'migrations/scripts/apply-embedding-profile-truncation.ts': 1,
  'migrations/scripts/clear-generated-image-placeholder-descriptions.ts': 1,
  'migrations/scripts/clear-scenario-seeded-chat-summaries.ts': 1,
  'migrations/scripts/collapse-duplicate-avatar-rolls-v1.ts': 1,
  'migrations/scripts/collapse-duplicate-chat-documents-v1.ts': 1,
  'migrations/scripts/collapse-duplicate-folders.ts': 1,
  'migrations/scripts/collapse-duplicate-provider-models-v1.ts': 1,
  'migrations/scripts/compress-chat-message-text.ts': 1,
  'migrations/scripts/compress-conversation-chunk-content.ts': 1,
  'migrations/scripts/compress-llm-log-payloads.ts': 1,
  'migrations/scripts/convert-equipped-outfit-to-arrays-v1.ts': 1,
  'migrations/scripts/convert-images-to-webp.ts': 1,
  'migrations/scripts/convert-project-files-to-document-stores.ts': 1,
  'migrations/scripts/convert-scenario-to-scenarios.ts': 1,
  'migrations/scripts/copy-file-metadata-beside-links-v1.ts': 1,
  'migrations/scripts/create-mount-points.ts': 1,
  'migrations/scripts/cutover-projects-to-store.ts': 1,
  'migrations/scripts/drop-files-table-v1.ts': 1,
  'migrations/scripts/fix-chat-message-counts.ts': 1,
  'migrations/scripts/fix-chat-updated-at-timestamps.ts': 1,
  'migrations/scripts/fix-memory-timestamps-from-source.ts': 1,
  'migrations/scripts/fix-text-embeddings-after-update.ts': 1,
  'migrations/scripts/impersonation-voice-mode.ts': 1,
  'migrations/scripts/migrate-character-photos-to-vault.ts': 1,
  'migrations/scripts/migrate-participant-status-field.ts': 1,
  'migrations/scripts/migrate-plugin-templates-to-native.ts': 1,
  'migrations/scripts/move-file-row-facts-onto-links-v1.ts': 1,
  'migrations/scripts/normalize-embeddings-unit-vectors.ts': 1,
  'migrations/scripts/normalize-vector-storage.ts': 1,
  'migrations/scripts/quantize-embeddings.ts': 1,
  'migrations/scripts/reabsorb-leftover-project-files.ts': 1,
  'migrations/scripts/realign-file-entry-sha256.ts': 2,
  'migrations/scripts/recompress-oversized-mount-blobs.ts': 1,
  'migrations/scripts/recompute-chat-last-message-at.ts': 1,
  'migrations/scripts/recompute-reinforced-importance-v1.ts': 1,
  'migrations/scripts/reembed-whisper-conversation-chunks-v1.ts': 1,
  'migrations/scripts/rekey-avatar-rolls-prompt-only-v1.ts': 1,
  'migrations/scripts/relink-files-to-mount-blobs.ts': 1,
  'migrations/scripts/rename-persona-columns.ts': 1,
  'migrations/scripts/repair-dangling-related-memory-edges-v1.ts': 1,
  'migrations/scripts/repair-doc-mount-file-link-folderids.ts': 1,
  'migrations/scripts/repair-duplicate-default-profiles-v1.ts': 1,
  'migrations/scripts/repair-files-mime-and-size-from-mount-blob.ts': 2,
  'migrations/scripts/repair-mount-blob-sha256-from-bytes.ts': 1,
  'migrations/scripts/restructure-file-storage-cleanup.ts': 1,
  'migrations/scripts/restructure-file-storage.ts': 1,
  'migrations/scripts/retarget-file-references-to-links-v1.ts': 1,
  'migrations/scripts/retire-memory-vector-entries-v1.ts': 1,
  'migrations/scripts/retire-prefill-on-gateway-claude-profiles.ts': 1,
  'migrations/scripts/retire-prefill-on-thinking-profiles.ts': 1,
  'migrations/scripts/rp-delimiter-kinds-v1.ts': 1,
  'migrations/scripts/split-profile-usage-counters-v1.ts': 1,
  'migrations/scripts/strip-anthropic-sampling-parameters-v1.ts': 1,
};

const planted = (sql: string, answer: string) => [
  `const sql = \`${sql}\`;`,
  `export const plantedMigration = { id: 'planted-v1', introducedInVersion: '5.1.0', ${answer} run };`,
].join('\n');

const CATCHES = [
  planted('UPDATE memories SET tier = 1', ''),
  planted('UPDATE "chats"\n  SET title = ?', ''),
  planted('UPDATE "${table}" SET name = ?', ''),
  planted('UPDATE OR IGNORE chats AS c SET title = ?', ''),
  // The change is made by a shared module.
  `import { closeHeldMarkdownByFrontmatter } from '../lib/held-markdown-policy';\n${planted('SELECT 1', '')}`,
] as const;
const PASSES = [
  planted('UPDATE memories SET tier = 1', 'carriedRows: { repair },'),
  planted('UPDATE memories SET tier = 1', "carriedRows: { noRepair: 'the column is made again here' },"),
  planted('UPDATE background_jobs SET status = 1', ''),
  planted('INSERT INTO tags VALUES (1) ON CONFLICT DO UPDATE SET name = 1', ''),
  planted('SELECT 1', ''),
] as const;
const DOOR = 'carriedRows on the migration: a repair from migrations/lib/row-repairs/, or a reason under noRepair';
const SEES = [
  'migrations/scripts/symmetrize-memory-links-v1.ts',
  'migrations/scripts/close-held-markdown-by-frontmatter-v1.ts',
] as const;

defineFence({
  name: 'a migration that changes carried rows says what a restore does',
  door: DOOR,
  roots: ['migrations/scripts'],
  sees: [...SEES],
  find: (file) => silentMigrations(file),
  baseline: NOT_YET_JUDGED,
  catches: [...CATCHES],
  passes: [...PASSES],
});

defineFence({
  name: 'a migration of 5.1 or later cannot wait to be judged',
  door: DOOR,
  roots: ['migrations/scripts'],
  sees: [...SEES],
  find: (file) => silentMigrations(file, (version) => compareVersions(version, '5.1.0') >= 0),
  catches: [...CATCHES],
  passes: [...PASSES, planted('UPDATE memories SET tier = 1', '').replace('5.1.0', '5.0.9')],
});

defineFence({
  name: 'a shared module that changes carried rows is known to the fences above',
  door: 'SHARED_UPDATES in this test, so that a script that imports the module has to answer',
  roots: ['migrations/lib'],
  sees: ['migrations/lib/held-markdown-policy.ts', 'migrations/lib/row-repairs/closed-files.ts'],
  find: (file) => (updatesCarriedRows(file.code) ? [{ line: 1, text: 'an UPDATE of a carried table' }] : []),
  allowed: SHARED_UPDATES,
  catches: ["db.prepare('UPDATE doc_mount_file_links SET allowEmbed = 0')"],
  passes: ["db.prepare('UPDATE background_jobs SET status = 1')", "db.prepare('SELECT 1')"],
});

describe('the answers', () => {
  const declared = migrations.flatMap((migration) => (migration.carriedRows ? [{ ...migration, carriedRows: migration.carriedRows }] : []));
  const repairs = declared.flatMap(({ id, introducedInVersion, carriedRows }) =>
    ('repair' in carriedRows ? [{ id, introducedInVersion, repair: carriedRows.repair }] : []));

  it('every repair is in the index that a restore reads, once, in the order of the migrations', () => {
    expect(ROW_REPAIRS.map((repair) => repair.id)).toEqual(repairs.map(({ id }) => id));
    for (const [index, { repair }] of repairs.entries()) expect(ROW_REPAIRS[index]).toBe(repair);
  });

  it('a repair has the id and the release of its migration, and something to run', () => {
    for (const { id, introducedInVersion, repair } of repairs) {
      expect([repair.id, repair.since]).toEqual([id, introducedInVersion]);
      expect(Boolean(repair.onFile) || Boolean(repair.onDatabase)).toBe(true);
    }
  });

  it('a migration that needs no repair says why', () => {
    const reasons = declared.flatMap(({ carriedRows }) => ('noRepair' in carriedRows ? [carriedRows.noRepair] : []));
    expect(reasons.length).toBeGreaterThan(0);
    for (const reason of reasons) expect(reason.split(/\s+/).length).toBeGreaterThan(4);
  });
});
