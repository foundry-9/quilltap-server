/**
 * Work that must account for every row (refactor 5.1, S1.P10), on a real
 * instance.
 *
 * A list leaves out a row that does not validate, and most lists still answer
 * empty when the read fails. Each of these took such a list for the whole
 * table: a vault whose character was left out was retired, the status of a
 * profile that was left out was deleted, the text of a chat that was left out
 * was not embedded again, and a vocabulary was fitted on what was left.
 *
 * A damaged row is damaged in the file, and a failed read is the driver's own
 * error for a bad disk.
 */

import '../../../helpers/real-instance-mocks';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { whileReadsFail } from '../../../helpers/failing-reads';
import { handleEmbeddingRefit } from '@/lib/background-jobs/handlers/embedding-refit';
import { handleEmbeddingReindexAll } from '@/lib/background-jobs/handlers/embedding-reindex';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { pruneEmbeddingStatus } from '@/lib/embedding/prune-embedding-status';
import { logger } from '@/lib/logger';
import { reconcileStoreNames } from '@/lib/mount-index/reconcile-store-names';
import { getRepositories } from '@/lib/repositories/factory';

jest.setTimeout(60_000);

let instance: RealInstance;
const repos = () => getRepositories();
const main = () => getRawDatabase()!;

beforeAll(async () => { instance = await startRealInstance('qt-every-row', { template: true }); }, 240_000);
afterAll(async () => { await instance?.stop(); });
beforeEach(() => {
  jest.clearAllMocks();
  main().exec('DELETE FROM background_jobs; DELETE FROM memories; DELETE FROM embedding_status; DELETE FROM conversation_chunks; DELETE FROM chats;');
});

const damage = (table: string, id: string, column: string, value: unknown) =>
  expect(main().prepare(`UPDATE "${table}" SET "${column}" = ? WHERE id = ?`).run(value, id).changes).toBe(1);

const defaultProfile = async (provider: 'BUILTIN' | 'OLLAMA') => {
  const { id } = await repos().embeddingProfiles.create({
    name: `Vectors ${crypto.randomUUID()}`, provider, modelName: 'm', baseUrl: 'http://localhost:11434', isDefault: true, tags: [],
  } as never);
  await repos().embeddingProfiles.makeDefault(id);
  return id;
};
const remember = async (content: string, characterId: string = crypto.randomUUID()) => (await repos().memories.create({
  characterId, content, summary: content, keywords: [], tags: [], importance: 0.5, source: 'MANUAL',
  reinforcementCount: 1, relatedMemoryIds: [], reinforcedImportance: 0.5,
} as never)).id;
const chatWithChunk = async () => {
  const chat = await repos().chats.create({ title: 'Kettle', contextSummary: null, tags: [], participants: [{
    id: crypto.randomUUID(), type: 'CHARACTER', characterId: crypto.randomUUID(), controlledBy: 'llm', displayOrder: 0, isActive: true,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  }] } as never);
  const chunk = await repos().conversationChunks.create({
    chatId: chat.id, interchangeIndex: 0, content: 'The kettle sang.', participantNames: [], messageIds: [],
  } as never);
  return { chatId: chat.id, chunkId: chunk.id };
};
const jobOf = async (type: 'EMBEDDING_REFIT' | 'EMBEDDING_REINDEX_ALL', payload: Record<string, unknown>) =>
  repos().backgroundJobs.create({
    type, status: 'PROCESSING', payload, priority: 100, attempts: 1, maxAttempts: 3, lastError: null,
    scheduledAt: new Date().toISOString(), startedAt: new Date().toISOString(), completedAt: null,
  } as never);
const queuedEntities = () => (main().prepare(`SELECT payload FROM background_jobs WHERE type = 'EMBEDDING_GENERATE'`).all() as Array<{ payload: string }>)
  .map(({ payload }) => (JSON.parse(payload) as { entityId: string }).entityId);
const warnings = () => (logger.warn as jest.Mock).mock.calls;

describe('fitting the vocabulary of the built-in embeddings', () => {
  const refit = async (profileId: string) => handleEmbeddingRefit(await jobOf('EMBEDDING_REFIT', { profileId, triggerReindex: false }));
  const vocabularyOf = async (profileId: string) => {
    const stored = await repos().tfidfVocabularies.findByProfileId(profileId);
    return stored && JSON.stringify(stored.vocabulary);
  };

  it('fits nothing when the memories of one character cannot be read', async () => {
    const profileId = await defaultProfile('BUILTIN');
    const unlucky = crypto.randomUUID();
    await remember('The lighthouse keeper whistles.');
    await remember('The harbormaster grumbles.', unlucky);

    const outcome = await whileReadsFail(main(), (sql, args) => /"?memories"?/.test(sql) && args.flat().includes(unlucky), () => refit(profileId));

    expect(outcome.hits).toBeGreaterThan(0);
    expect(outcome.error).toMatchObject({ code: 'READ_FAILED' });
    expect(await vocabularyOf(profileId)).toBeNull();
  });

  it('fits nothing when it cannot be read who has memories', async () => {
    const profileId = await defaultProfile('BUILTIN');
    await remember('The lighthouse keeper whistles.');

    const outcome = await whileReadsFail(main(), (sql) => /DISTINCT characterId FROM memories/.test(sql), () => refit(profileId));

    expect(outcome.hits).toBeGreaterThan(0);
    expect(outcome.error).toMatchObject({ code: 'READ_FAILED' });
  });

  it('fits nothing when the help pages cannot be read', async () => {
    const profileId = await defaultProfile('BUILTIN');
    await remember('The lighthouse keeper whistles.');
    const mend = instance.breakTable('help_docs');
    try {
      await expect(refit(profileId)).rejects.toMatchObject({ code: 'READ_FAILED' });
    } finally {
      mend();
    }
    expect(await vocabularyOf(profileId)).toBeNull();
  });

  it('leaves out a memory that is damaged, and fits the rest', async () => {
    const profileId = await defaultProfile('BUILTIN');
    await remember('The lighthouse keeper whistles.');
    damage('memories', await remember('The harbormaster grumbles.'), 'importance', 7);

    await refit(profileId);

    expect(await vocabularyOf(profileId)).toContain('lighthous');
    expect(await vocabularyOf(profileId)).not.toContain('harbormast');
  });
});

describe('embedding everything again', () => {
  const reindex = async (profileId: string) => handleEmbeddingReindexAll(await jobOf('EMBEDDING_REINDEX_ALL', { profileId, scope: 'all' }));

  it('embeds the text of a chat whose own row is damaged', async () => {
    const profileId = await defaultProfile('OLLAMA');
    const { chatId, chunkId } = await chatWithChunk();
    damage('chats', chatId, 'createdAt', 'last Tuesday');

    await reindex(profileId);

    expect(queuedEntities()).toContain(chunkId);
  });

  it('says which chat it could not read, and embeds the others', async () => {
    const profileId = await defaultProfile('OLLAMA');
    const unlucky = await chatWithChunk();
    const lucky = await chatWithChunk();

    const outcome = await whileReadsFail(
      main(), (sql, args) => /conversation_chunks/.test(sql) && args.flat().includes(unlucky.chatId), () => reindex(profileId));

    expect(outcome.error).toBeUndefined();
    expect(outcome.hits).toBeGreaterThan(0);
    expect(queuedEntities()).toContain(lucky.chunkId);
    expect(queuedEntities()).not.toContain(unlucky.chunkId);
    expect(warnings()).toContainEqual([
      expect.stringContaining('could not read everything'),
      expect.objectContaining({ leftOut: [expect.objectContaining({ part: 'conversation chunks', ids: [unlucky.chatId] })] }),
    ]);
  });

  it('says so when the help pages cannot be read, and embeds the memories', async () => {
    const profileId = await defaultProfile('OLLAMA');
    const memoryId = await remember('The lighthouse keeper whistles.');
    const mend = instance.breakTable('help_docs');
    try {
      await reindex(profileId);
    } finally {
      mend();
    }

    expect(queuedEntities()).toContain(memoryId);
    expect(warnings()).toContainEqual([
      expect.stringContaining('could not read everything'),
      expect.objectContaining({ leftOut: expect.arrayContaining([expect.objectContaining({ part: 'help pages' })]) }),
    ]);
  });

  it('fails, with nothing queued, when the memories of a character cannot be read', async () => {
    const profileId = await defaultProfile('OLLAMA');
    const unlucky = crypto.randomUUID();
    await remember('The harbormaster grumbles.', unlucky);

    const outcome = await whileReadsFail(main(), (sql, args) => /"?memories"?/.test(sql) && args.flat().includes(unlucky), () => reindex(profileId));

    expect(outcome.hits).toBeGreaterThan(0);
    expect(outcome.error).toMatchObject({ code: 'READ_FAILED' });
    expect(queuedEntities()).toEqual([]);
  });
});

describe('the names of the document stores', () => {
  const vaultOf = async (name: string) => {
    const character = await repos().characters.create({ name, description: 'Keeps the light.' } as never);
    const mountPointId = character.characterDocumentMountPointId!;
    const nameNow = () => (getRawMountIndexDatabase()!.prepare('SELECT name FROM doc_mount_points WHERE id = ?').get(mountPointId) as { name: string }).name;
    return { id: character.id, nameNow };
  };

  it('keeps the name of the vault of a character whose row is damaged, also beside a namesake', async () => {
    const first = await vaultOf('Ottoline');
    const second = await vaultOf('Ottoline');
    const before = [first.nameNow(), second.nameNow()];
    damage('characters', first.id, 'controlledBy', 'nobody');

    await reconcileStoreNames('test');

    expect([first.nameNow(), second.nameNow()]).toEqual(before);
    damage('characters', first.id, 'controlledBy', 'llm');
  });

  it('renames nothing when the characters cannot be read', async () => {
    const vault = await vaultOf('Barnaby');
    const before = vault.nameNow();

    const outcome = await whileReadsFail(main(), (sql) => /FROM "?characters"?/.test(sql), () => reconcileStoreNames('test'));

    expect(vault.nameNow()).toBe(before);
    expect(outcome.error).toMatchObject({ code: 'READ_FAILED' });
  });
});

describe('the embedding status of a profile', () => {
  it('stays when the row of the profile is damaged, and goes when the profile is gone', async () => {
    const memoryId = await remember('The lighthouse keeper whistles.');
    const damaged = await defaultProfile('OLLAMA');
    const gone = crypto.randomUUID();
    await repos().embeddingStatus.markAsEmbedded('MEMORY', memoryId, damaged);
    await repos().embeddingStatus.markAsEmbedded('MEMORY', memoryId, gone);
    damage('embedding_profiles', damaged, 'createdAt', 'last Tuesday');

    await pruneEmbeddingStatus();

    const left = main().prepare('SELECT DISTINCT profileId FROM embedding_status').all();
    main().prepare('DELETE FROM embedding_profiles WHERE id = ?').run(damaged);
    expect(left).toEqual([{ profileId: damaged }]);
  });
});
