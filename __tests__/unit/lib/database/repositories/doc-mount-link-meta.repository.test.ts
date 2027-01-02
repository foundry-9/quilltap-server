/**
 * `DocMountLinkMetaRepository` (refactor 4.17 file identity spec §5.5,
 * Phase 7) on real SQLite: `doc_mount_link_meta` and `doc_mount_link_subjects`
 * in a mount-index database, made by the repository on first use.
 *
 * Covers the writers (a bridge's upsert, later subjects and tags, the
 * keep-what-is-there forms for the boot step and restore), the readers
 * (`findByLinkIds`, `findByGenerationKey`, `findLinksBySubject(s)`), the
 * rule that nothing lands for a link that is not there, and the table shape.
 *
 * Deletion is the links repository's (`removeLinkTx`), covered in
 * `doc-mount-remove-link.test.ts`.
 */

import path from 'path';
import { randomUUID } from 'crypto';

// Load the real binding by ABSOLUTE root path (see TESTING_GUIDE.md).
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

import { logger } from '@/lib/logger';
import { DocMountLinkMetaRepository } from '@/lib/database/repositories/doc-mount-link-meta.repository';

let db: any;
let repo: DocMountLinkMetaRepository;

/** A link row: the existence check and the generation-key join need only its id. */
function link(): string {
  const id = randomUUID();
  db.prepare('INSERT INTO doc_mount_file_links (id) VALUES (?)').run(id);
  return id;
}

const subjectsOf = (linkId: string): string[] =>
  (db.prepare('SELECT subjectId FROM doc_mount_link_subjects WHERE linkId = ? ORDER BY subjectId').all(linkId) as Array<{ subjectId: string }>)
    .map(r => r.subjectId);
const count = (table: string): number => (db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number }).c;

beforeEach(() => {
  jest.spyOn(logger, 'warn').mockImplementation(() => logger);
  jest.spyOn(logger, 'debug').mockImplementation(() => logger);
  db = new Database(':memory:');
  db.exec('CREATE TABLE doc_mount_file_links (id TEXT PRIMARY KEY)');
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = db;
  (globalThis as Record<string, unknown>).__quilltapMountIndexDegraded = false;
  repo = new DocMountLinkMetaRepository();
});

afterEach(() => {
  jest.restoreAllMocks();
  try { db.close(); } catch { /* ignore */ }
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = undefined;
});

describe('DocMountLinkMetaRepository', () => {
  it('makes both tables with the spec\'s keys and indexes, and verifies them', async () => {
    expect(await repo.verifyStructure()).toBeNull();
    const indexes = (db.prepare(`SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name LIKE 'doc_mount_link_%'`).all() as Array<{ name: string; sql: string | null }>);
    const byName = Object.fromEntries(indexes.map(i => [i.name, i.sql]));
    expect(byName.idx_doc_mount_link_meta_generationKey).toMatch(/WHERE "generationKey" IS NOT NULL/);
    expect(byName.idx_doc_mount_link_subjects_subject).toMatch(/"subjectId"/);
    expect(db.prepare('PRAGMA foreign_key_list(doc_mount_link_meta)').all()).toEqual([]);
    expect(db.prepare('PRAGMA foreign_key_list(doc_mount_link_subjects)').all()).toEqual([]);
    const pk = (db.prepare('PRAGMA table_info(doc_mount_link_subjects)').all() as Array<{ name: string; pk: number }>)
      .filter(c => c.pk > 0).map(c => c.name);
    expect(pk).toEqual(['linkId', 'subjectId']);
  });

  it('names a missing column', async () => {
    db.exec(`CREATE TABLE doc_mount_link_meta ("linkId" TEXT PRIMARY KEY, "category" TEXT, "generationKey" TEXT)`);
    expect(await repo.verifyStructure()).toMatch(/doc_mount_link_meta in mount-index database is missing columns: source/);
  });

  it('writes a bridge\'s meta and subjects with the link, and reads them back by link', async () => {
    const linkId = link();
    const [chat, character] = [randomUUID(), randomUUID()];

    await repo.upsertLinkMeta(linkId, {
      meta: {
        category: 'IMAGE', source: 'GENERATED', width: 832, height: 1216,
        generationPrompt: 'a portrait', generationModel: 'painter', generationKey: 'k-1',
        generationModeration: 'moderated', tags: [character],
      },
      subjects: [chat, character, chat],
    });

    const meta = (await repo.findByLinkIds([linkId, randomUUID()])).get(linkId);
    expect(meta).toMatchObject({
      linkId, category: 'IMAGE', source: 'GENERATED', width: 832, height: 1216,
      generationPrompt: 'a portrait', generationModel: 'painter', generationRevisedPrompt: null,
      generationKey: 'k-1', generationModeration: 'moderated', tags: [character],
    });
    expect(subjectsOf(linkId)).toEqual([chat, character].sort());
  });

  it('re-describes a link re-pointed at new bytes, keeping its createdAt and its subjects', async () => {
    const linkId = link();
    const [first, second] = [randomUUID(), randomUUID()];
    await repo.upsertLinkMeta(linkId, { meta: { category: 'IMAGE', source: 'UPLOADED', width: 1, height: 1 }, subjects: [first] });
    const before = db.prepare('SELECT createdAt FROM doc_mount_link_meta WHERE linkId = ?').get(linkId).createdAt;

    await repo.upsertLinkMeta(linkId, { meta: { category: 'IMAGE', source: 'GENERATED', width: 2, height: 3 }, subjects: [second] });

    const row = db.prepare('SELECT * FROM doc_mount_link_meta WHERE linkId = ?').get(linkId);
    expect(row).toMatchObject({ source: 'GENERATED', width: 2, height: 3, createdAt: before });
    expect(subjectsOf(linkId)).toEqual([first, second].sort());
  });

  it('refuses meta that does not fit the schema, writing nothing', async () => {
    const linkId = link();
    expect(await repo.verifyStructure()).toBeNull();
    await expect(repo.upsertLinkMeta(linkId, { meta: { category: 'ARCHIVE' as never, source: 'UPLOADED' } })).rejects.toThrow();
    expect(count('doc_mount_link_meta')).toBe(0);
  });

  it('writes nothing for a link that is not there', async () => {
    const ghost = randomUUID();
    await repo.upsertLinkMeta(ghost, { meta: { category: 'IMAGE', source: 'UPLOADED' }, subjects: [randomUUID()] });
    expect(await repo.addSubject(ghost, randomUUID())).toBe(false);
    expect(await repo.addRows(
      [{ linkId: ghost, category: 'IMAGE', source: 'UPLOADED', tags: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }],
      [{ linkId: ghost, subjectId: randomUUID(), createdAt: new Date().toISOString() }],
    )).toEqual({ meta: 0, subjects: 0 });
    expect(count('doc_mount_link_meta')).toBe(0);
    expect(count('doc_mount_link_subjects')).toBe(0);
  });

  it('adds later subjects once each, and skips one that is not an id', async () => {
    const linkId = link();
    const message = randomUUID();
    expect(await repo.addSubject(linkId, message)).toBe(true);
    expect(await repo.addSubject(linkId, message)).toBe(false);
    expect(await repo.addSubjects(linkId, ['not-an-id', randomUUID()])).toBe(1);
    expect(subjectsOf(linkId)).toHaveLength(2);
  });

  it('finds the links filed for one subject or many', async () => {
    const [a, b, c] = [link(), link(), link()];
    const [chat, other] = [randomUUID(), randomUUID()];
    await repo.addSubjects(a, [chat]);
    await repo.addSubjects(b, [chat, other]);
    await repo.addSubjects(c, [other]);

    expect((await repo.findLinksBySubject(chat)).sort()).toEqual([a, b].sort());
    const many = await repo.findLinksBySubjects([chat, other, randomUUID()]);
    expect(many.size).toBe(2);
    expect(many.get(other)?.sort()).toEqual([b, c].sort());
    expect(await repo.findLinksBySubjects([])).toEqual(new Map());
  });

  it('says when each link was filed for a subject, and throws when that cannot be read', async () => {
    const [early, late] = [link(), link()];
    const chat = randomUUID();
    const at = (linkId: string, createdAt: string) => ({ linkId, subjectId: chat, createdAt });
    await repo.addRows([], [at(early, '2026-01-01T00:00:00.000Z'), at(late, '2026-02-01T00:00:00.000Z')]);
    expect(await repo.findFilingTimes(chat)).toEqual(new Map([[early, '2026-01-01T00:00:00.000Z'], [late, '2026-02-01T00:00:00.000Z']]));
    db.exec('DROP TABLE doc_mount_link_subjects');
    await expect(repo.findFilingTimes(chat)).rejects.toMatchObject({ code: 'READ_FAILED' });
  });

  it('finds the live links holding a generation key, newest first', async () => {
    const [older, newer, other] = [link(), link(), link()];
    await repo.addRows([
      { linkId: older, category: 'IMAGE', source: 'GENERATED', generationKey: 'roll', tags: [], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
      { linkId: newer, category: 'IMAGE', source: 'GENERATED', generationKey: 'roll', tags: [], createdAt: '2026-02-01T00:00:00.000Z', updatedAt: '2026-02-01T00:00:00.000Z' },
      { linkId: other, category: 'IMAGE', source: 'GENERATED', generationKey: 'another', tags: [], createdAt: '2026-03-01T00:00:00.000Z', updatedAt: '2026-03-01T00:00:00.000Z' },
    ], []);
    // A meta row whose link has gone (written by hand: no writer leaves one).
    db.prepare(`INSERT INTO doc_mount_link_meta (linkId, category, source, generationKey, tags, createdAt, updatedAt)
                VALUES (?, 'IMAGE', 'GENERATED', 'roll', '[]', '2026-04-01T00:00:00.000Z', '2026-04-01T00:00:00.000Z')`).run(randomUUID());

    expect((await repo.findByGenerationKey('roll')).map(m => m.linkId)).toEqual([newer, older]);
    expect(await repo.findByGenerationKey('')).toEqual([]);
  });

  it('adds and removes tags on meta, and leaves a link with no meta alone', async () => {
    const linkId = link();
    const bare = link();
    const [t1, t2] = [randomUUID(), randomUUID()];
    await repo.upsertLinkMeta(linkId, { meta: { category: 'IMAGE', source: 'UPLOADED', tags: [t1] } });

    expect(await repo.addTag(linkId, t2)).toBe(true);
    expect(await repo.addTag(linkId, t2)).toBe(false);
    expect(await repo.removeTag(linkId, t1)).toBe(true);
    expect(await repo.removeTag(linkId, t1)).toBe(false);
    expect((await repo.findByLinkIds([linkId])).get(linkId)?.tags).toEqual([t2]);

    expect(await repo.addTag(bare, t1)).toBe(false);
    expect(count('doc_mount_link_meta')).toBe(1);
  });

  it('addLinkMeta and addRows keep meta already there', async () => {
    const linkId = link();
    const [s1, s2] = [randomUUID(), randomUUID()];
    await repo.upsertLinkMeta(linkId, { meta: { category: 'IMAGE', source: 'GENERATED' }, subjects: [s1] });

    expect(await repo.addLinkMeta(linkId, { meta: { category: 'DOCUMENT', source: 'UPLOADED' }, subjects: [s2] }))
      .toEqual({ meta: 0, subjects: 1 });
    expect((await repo.findByLinkIds([linkId])).get(linkId)).toMatchObject({ category: 'IMAGE', source: 'GENERATED' });
    expect(subjectsOf(linkId)).toEqual([s1, s2].sort());
  });

  it('skips a malformed meta row on read, with a warning', async () => {
    const good = link();
    const bad = link();
    await repo.upsertLinkMeta(good, { meta: { category: 'IMAGE', source: 'UPLOADED' } });
    db.prepare(`INSERT INTO doc_mount_link_meta (linkId, category, source, tags, createdAt, updatedAt) VALUES (?, 'NOPE', 'UPLOADED', '{', ?, ?)`)
      .run(bad, new Date().toISOString(), new Date().toISOString());

    const found = await repo.findByLinkIds([good, bad]);
    expect([...found.keys()]).toEqual([good]);
    expect(logger.warn).toHaveBeenCalledWith('Skipped a malformed link meta row', expect.objectContaining({ linkId: bad }));
  });
});

describe('DocMountLinkMetaRepository: the Phase 8 readers', () => {
  /** Links with a store and content, for the reads that join them. */
  function richLink(mountPointId: string, sha256: string): string {
    const id = randomUUID();
    const fileId = randomUUID();
    db.prepare('INSERT INTO doc_mount_files (id, sha256) VALUES (?, ?)').run(fileId, sha256);
    db.prepare('INSERT INTO doc_mount_file_links (id, mountPointId, fileId) VALUES (?, ?, ?)').run(id, mountPointId, fileId);
    return id;
  }

  beforeEach(() => {
    db.exec('ALTER TABLE doc_mount_file_links ADD COLUMN mountPointId TEXT');
    db.exec('ALTER TABLE doc_mount_file_links ADD COLUMN fileId TEXT');
    db.exec('CREATE TABLE doc_mount_files (id TEXT PRIMARY KEY, sha256 TEXT)');
  });

  it('answers each link\'s subjects, oldest first, and nothing for a link with none', async () => {
    const [a, b] = [link(), link()];
    const [s1, s2] = [randomUUID(), randomUUID()];
    await repo.addSubject(a, s1);
    await repo.addSubject(a, s2);
    const found = await repo.findSubjectsByLinkIds([a, b]);
    expect([...(found.get(a) ?? [])].sort()).toEqual([s1, s2].sort());
    expect(found.has(b)).toBe(false);
    expect((await repo.findSubjectsByLinkIds([])).size).toBe(0);
  });

  it('finds live links by tag, newest first, and leaves a gone link out', async () => {
    const tag = randomUUID();
    const [older, newer, other] = [link(), link(), link()];
    await repo.upsertLinkMeta(older, { meta: { category: 'IMAGE', source: 'GENERATED', tags: [tag] } });
    await new Promise(r => setTimeout(r, 5));
    await repo.upsertLinkMeta(newer, { meta: { category: 'IMAGE', source: 'GENERATED', tags: [tag, randomUUID()] } });
    await repo.upsertLinkMeta(other, { meta: { category: 'IMAGE', source: 'GENERATED', tags: [randomUUID()] } });
    expect((await repo.findByTag(tag)).map(m => m.linkId)).toEqual([newer, older]);
    db.prepare('DELETE FROM doc_mount_file_links WHERE id = ?').run(newer);
    expect((await repo.findByTag(tag)).map(m => m.linkId)).toEqual([older]);
  });

  it('counts the live links carrying each tag (the tag list\'s file count, Phase 8 part 2)', async () => {
    const [harbour, oysters] = [randomUUID(), randomUUID()];
    const [a, b, gone] = [link(), link(), link()];
    await repo.upsertLinkMeta(a, { meta: { category: 'IMAGE', source: 'UPLOADED', tags: [harbour, oysters] } });
    await repo.upsertLinkMeta(b, { meta: { category: 'DOCUMENT', source: 'UPLOADED', tags: [harbour] } });
    await repo.upsertLinkMeta(gone, { meta: { category: 'IMAGE', source: 'UPLOADED', tags: [harbour] } });
    db.prepare('DELETE FROM doc_mount_file_links WHERE id = ?').run(gone);

    const counts = await repo.findTagUsageCounts();

    expect(counts.get(harbour)).toBe(2);
    expect(counts.get(oysters)).toBe(1);
    expect(counts.has(randomUUID())).toBe(false);
  });

  it('lists live generated pictures only', async () => {
    const [generated, uploaded, document] = [link(), link(), link()];
    await repo.upsertLinkMeta(generated, { meta: { category: 'IMAGE', source: 'GENERATED' } });
    await repo.upsertLinkMeta(uploaded, { meta: { category: 'IMAGE', source: 'UPLOADED' } });
    await repo.upsertLinkMeta(document, { meta: { category: 'DOCUMENT', source: 'GENERATED' } });
    expect((await repo.findGeneratedImages()).map(m => m.linkId)).toEqual([generated]);
  });

  it('finds the meta of the links in the given stores, each with its store', async () => {
    const [storeA, storeB, storeC] = [randomUUID(), randomUUID(), randomUUID()];
    const inA = richLink(storeA, 'a'.repeat(64));
    const inB = richLink(storeB, 'b'.repeat(64));
    const inC = richLink(storeC, 'c'.repeat(64));
    richLink(storeA, 'd'.repeat(64)); // a link with no meta is not counted
    for (const id of [inA, inB, inC]) await repo.upsertLinkMeta(id, { meta: { category: 'DOCUMENT', source: 'UPLOADED' } });
    const found = await repo.findInMountPoints([storeA, storeB]);
    expect(found.map(f => [f.mountPointId, f.meta.linkId]).sort()).toEqual([[storeA, inA], [storeB, inB]].sort());
    expect(await repo.findInMountPoints([])).toEqual([]);
  });

  it('answers moderation verdicts by content hash, one query over meta, links and content', async () => {
    const shared = 'e'.repeat(64);
    const original = richLink(randomUUID(), shared);
    const moderated = richLink(randomUUID(), 'f'.repeat(64));
    const plain = richLink(randomUUID(), '0'.repeat(64));
    await repo.upsertLinkMeta(original, { meta: { category: 'IMAGE', source: 'GENERATED', generationModeration: 'uncensored-routed' } });
    await repo.upsertLinkMeta(moderated, { meta: { category: 'IMAGE', source: 'GENERATED', generationModeration: 'moderated' } });
    await repo.upsertLinkMeta(plain, { meta: { category: 'IMAGE', source: 'UPLOADED' } });
    const rows = await repo.findModerationBySha256s([shared, 'f'.repeat(64), '0'.repeat(64)], ['uncensored-routed', 'uncensored-profile']);
    expect(rows).toEqual([{ sha256: shared, linkId: original, generationModeration: 'uncensored-routed' }]);
    expect(await repo.findModerationBySha256s([], ['uncensored-routed'])).toEqual([]);
  });

  it('answers none, logged, when a join cannot be read', async () => {
    const logged = jest.spyOn(logger, 'error').mockImplementation(() => logger);
    db.exec('DROP TABLE doc_mount_files');
    expect(await repo.findModerationBySha256s(['e'.repeat(64)], ['uncensored-routed'])).toEqual([]);
    expect(logged).toHaveBeenCalledWith('Moderation lookup by content hash failed', expect.objectContaining({ asked: 1 }));
  });
});
