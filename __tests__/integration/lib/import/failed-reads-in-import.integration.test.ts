/**
 * What an import makes of something here that it cannot read (refactor 5.1,
 * S1.P23). A real instance, with real failures: a vault whose properties do not
 * parse, and a damaged table.
 *
 * - Whether a character or project is here is asked of its row, not of its store.
 * - "Could not be read" is not "not here": nothing is cleared or left out for it
 *   without a word.
 * - What only the answer shows does not report an import that is saved as failed.
 */

// A chat that is imported is queued for search: no real job child runs it.
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));

jest.unmock('@/lib/file-storage/manager');
jest.unmock('@/lib/file-storage/user-uploads-bridge');

import '../../../helpers/real-instance-mocks';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { CharacterVaultUnavailableError } from '@/lib/characters/vault/layout';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { executeImport, previewImport } from '@/lib/import/quilltap-import-service';
import { importDisguiseTimeline } from '@/lib/import/quilltap-import/import-disguise-timeline';
import { createIdMappingState } from '@/lib/import/quilltap-import/types';
import { importLegacyChat, importMultiCharacterChat } from '@/lib/import/sillytavern-import-service';
import { updateInstanceSettings } from '@/lib/instance-settings';
import { writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { getRepositories } from '@/lib/repositories/factory';
import { sha256OfString } from '@/lib/utils/sha256';
import type { STChat } from '@/lib/sillytavern/chat';

jest.setTimeout(60_000);

const AT = '2026-01-05T10:00:00.000Z';
let instance: RealInstance;
let mends: Array<() => void> = [];
const repos = () => getRepositories();
const damage = (table: string) => { mends.push(instance.breakTable(table)); };
const mendAll = () => { for (const mend of mends.splice(0)) mend(); };

let sound: any;
let broken: any;
let brokenProject: any;
let brokenGroup: any;
let profileId: string;

const bundle = (exportType: string, data: object) => ({
  manifest: { format: 'quilltap-export', version: '1.0', exportType, createdAt: AT, appVersion: '5.1.0', settings: {}, counts: {} },
  data,
}) as any;
const run = (file: any, more: object = {}) =>
  executeImport(SINGLE_USER_ID, file, { conflictStrategy: 'skip', includeMemories: false, includeRelatedEntities: false, ...more } as never);

beforeAll(async () => {
  instance = await startRealInstance('failed-reads-in-import', { template: true });
  sound = await repos().characters.create({ name: 'Sound', controlledBy: 'llm' } as never);
  broken = await repos().characters.create({ name: 'Broken', controlledBy: 'llm' } as never);
  await writeDatabaseDocument(broken.characterDocumentMountPointId, 'properties.json', '{ "title": oops');
  brokenProject = await repos().projects.create({ name: 'Voyage', characterRoster: [], state: {} } as never);
  await writeDatabaseDocument(brokenProject.officialMountPointId, 'properties.json', '{ "color": oops');
  brokenGroup = await repos().groups.create({ name: 'The Wreckers', state: {} } as never);
  await writeDatabaseDocument(brokenGroup.officialMountPointId, 'properties.json', '{ "color": oops');
  profileId = (await repos().connections.create({
    name: 'A Quiet Profile', provider: 'OPENAI', modelName: 'gpt-4o', parameters: {},
  } as never)).id;
  // The premises: a read of either does fail.
  await expect(repos().characters.findById(broken.id)).rejects.toThrow(CharacterVaultUnavailableError);
  await expect(repos().projects.findById(brokenProject.id)).rejects.toThrow();
  await expect(repos().groups.findById(brokenGroup.id)).rejects.toThrow();
}, 240_000);

afterEach(() => {
  mendAll();
  jest.restoreAllMocks();
});
afterAll(async () => { await instance?.stop(); });

describe('something here whose store cannot be read', () => {
  it('is still a member of an imported group, and does not stop the import', async () => {
    const id = crypto.randomUUID();
    const result = await run(bundle('groups', {
      groups: [{
        id, name: 'The Lamplighters', description: null, instructions: null, state: {}, officialMountPointId: null,
        createdAt: AT, updatedAt: AT, _memberCharacterIds: [broken.id, sound.id],
      }],
    }));
    expect(result.warnings).toEqual([]);
    expect(result.success).toBe(true);
    const group = (await repos().groups.findAll()).find((g) => g.name === 'The Lamplighters')!;
    const members = await repos().groupCharacterMembers.findByGroupId(group.id);
    expect(members.map((m) => m.characterId).sort()).toEqual([broken.id, sound.id].sort());
  });

  const libraryFile = (text: string, more: object) => ({
    id: crypto.randomUUID(), fileName: 'note.bin', originalFileName: 'note.bin', mimeType: 'application/octet-stream',
    originalMimeType: 'application/octet-stream', fileType: 'blob', sha256: sha256OfString(text), size: text.length,
    description: '', folder: '', storeKind: 'uploads', projectId: null,
    meta: { category: 'DOCUMENT', source: 'UPLOADED', tags: [], createdAt: AT, updatedAt: AT },
    subjects: [], createdAt: AT, updatedAt: AT, dataBase64: Buffer.from(text).toString('base64'), ...more,
  });
  const linksFiledFor = async (id: string) => {
    const linkIds = (await repos().docMountLinkMeta.findLinksBySubjects([id])).get(id) ?? [];
    return repos().docMountFileLinks.findByIdsWithContent(linkIds);
  };

  it('keeps the file filed for that character', async () => {
    const result = await run(bundle('files', { libraryFiles: [libraryFile('for the broken one', { subjects: [broken.id] })] }));
    expect(result.warnings).toEqual([]);
    expect(await linksFiledFor(broken.id)).toHaveLength(1);
  });

  it('takes the file of that project into its own store', async () => {
    const result = await run(bundle('files', {
      libraryFiles: [libraryFile('for the voyage', { projectId: brokenProject.id, storeKind: 'project', subjects: [brokenProject.id] })],
    }));
    expect(result.warnings).toEqual([]);
    expect((await linksFiledFor(brokenProject.id)).map((link) => link.mountPointId)).toEqual([brokenProject.officialMountPointId]);
  });
});

describe('a file that holds what is here with a store that cannot be read', () => {
  /** The three as another export of this instance has them. */
  const carried = (characterId: string = broken.id) => bundle('characters', {
    characters: [{ id: characterId, name: 'Broken', controlledBy: 'llm', tags: [], createdAt: AT, updatedAt: AT }],
    projects: [{ id: brokenProject.id, name: 'Voyage', characterRoster: [], state: {}, createdAt: AT, updatedAt: AT }],
    groups: [{ id: brokenGroup.id, name: 'The Wreckers', state: {}, createdAt: AT, updatedAt: AT }],
  });

  it('is previewed, and each is said to be here', async () => {
    const { entities, conflictCounts } = await previewImport(carried());
    expect(entities.characters).toEqual([expect.objectContaining({ id: broken.id, exists: true })]);
    expect(entities.projects).toEqual([expect.objectContaining({ id: brokenProject.id, exists: true })]);
    expect(entities.groups).toEqual([expect.objectContaining({ id: brokenGroup.id, exists: true })]);
    expect(conflictCounts).toMatchObject({ characters: 1, projects: 1, groups: 1 });
  });

  it('finds that character by name too, when the file is from another instance', async () => {
    const elsewhere = crypto.randomUUID();
    const { entities } = await previewImport(carried(elsewhere));
    expect(entities.characters).toEqual([expect.objectContaining({ id: elsewhere, exists: true, matchedExistingId: broken.id })]);
  });

  it('passes over each when what is here is to be kept', async () => {
    const result = await run(carried());
    expect(result.warnings).toEqual([]);
    expect(result.skipped).toMatchObject({ characters: 1, projects: 1, groups: 1 });
  });

  it('is refused for the ids that are taken, when it is to keep them', async () => {
    const result = await run(carried(), { preserveIds: true });
    expect(result.success).toBe(false);
    expect(result.warnings).toContain(`Import refused before anything was written: Preserve IDs collision for character ${broken.id}`);
  });
});

describe('an import that keeps ids', () => {
  it('stops before anything is written when the stored files cannot be read', async () => {
    const storeId = crypto.randomUUID();
    damage('doc_mount_blobs');
    const result = await run(bundle('document-stores', {
      mountPoints: [{
        id: storeId, name: 'Charts', basePath: '', mountType: 'database', storeType: 'documents',
        includePatterns: [], excludePatterns: [], enabled: true, createdAt: AT, updatedAt: AT,
      }],
      folders: [], documents: [], projectLinks: [],
      blobs: [{
        mountPointId: storeId, relativePath: 'reef.bin', originalFileName: 'reef.bin',
        originalMimeType: 'application/octet-stream', storedMimeType: 'application/octet-stream', sizeBytes: 4,
        sha256: sha256OfString('reef'), description: '', blobId: crypto.randomUUID(), dataBase64: Buffer.from('reef').toString('base64'),
      }],
    }), { preserveIds: true });
    expect(result.success).toBe(false);
    expect(result.warnings).toEqual([expect.stringMatching(/^Import refused before anything was written: /)]);
    expect(await repos().docMountPoints.findById(storeId)).toBeNull();
  });
});

describe('the disguises of an imported chat', () => {
  const disguised = async () => {
    const participantId = crypto.randomUUID();
    const chat = await repos().chats.create({
      title: 'Kettle', contextSummary: null, tags: [],
      participants: [{
        id: participantId, type: 'CHARACTER', characterId: sound.id, controlledBy: 'llm', displayOrder: 0,
        isActive: true, status: 'active', createdAt: AT, updatedAt: AT,
      }],
    } as never);
    const row = {
      id: crypto.randomUUID(), chatId: chat.id, participantId, characterId: sound.id, entryIndex: 0, effectiveAt: AT,
      kind: 'off', disguiseId: null, disguiseName: null, snapshot: null, announcement: 'none', knownTo: 'everyone',
      outfitEntryBefore: null, sourceMountPointId: sound.characterDocumentMountPointId, sourcePath: 'Disguises/baker.md',
      hostMessageId: null, source: 'operator', createdAt: AT,
    };
    const idMaps = createIdMappingState();
    idMaps.chats.set(chat.id, chat.id);
    const warnings: string[] = [];
    // As `executeImport` runs it.
    const write = () => withStrictRepositoryFailures(() => importDisguiseTimeline([row], idMaps, repos(), warnings));
    return { chat, warnings, write };
  };

  it('keep the store they came from when the stores here cannot be read', async () => {
    const { chat, write } = await disguised();
    damage('doc_mount_points');
    expect(await write()).toBe(1);
    const [kept] = await repos().disguiseTimeline.findByChatId(chat.id);
    expect(kept.sourceMountPointId).toBe(sound.characterDocumentMountPointId);
  });

  it('are named in a warning when they are left out because the chat cannot be read', async () => {
    const { chat, warnings, write } = await disguised();
    damage('chat_messages');
    expect(await write()).toBe(0);
    expect(warnings).toEqual([expect.stringMatching(/disguise.*could not be read/i)]);
    mendAll();
    expect(await repos().disguiseTimeline.findByChatId(chat.id)).toEqual([]);
  });
});

describe('a SillyTavern chat', () => {
  const chatData: STChat = { messages: [
    { name: 'Tobiah', is_user: true, is_name: true, send_date: Date.parse(AT), mes: 'Is the lamp lit?' },
    { name: 'Sound', is_user: false, is_name: true, send_date: Date.parse(AT) + 60_000, mes: 'Since four.' },
  ] } as never;
  const mapped = (more: object = {}) => importMultiCharacterChat(SINGLE_USER_ID, {
    chatData,
    mappings: [
      { speakerName: 'Tobiah', isUser: true, mappingType: 'create_persona', entityName: 'Tobiah' },
      { speakerName: 'Sound', isUser: false, mappingType: 'existing_character', entityId: sound.id, controlledBy: 'llm' },
    ],
    defaultConnectionProfileId: profileId,
    ...more,
  } as never, repos());
  /** The reads that only the answer needs fail, once the chat and its lines are in. */
  const failTheAnswer = () => {
    damage('tags');
    const { chats } = repos();
    const read = chats.getMessages.bind(chats);
    let whole = true;
    jest.spyOn(chats, 'getMessages').mockImplementation((chatId) => {
      if (whole) damage('chat_messages');
      whole = false;
      return read(chatId);
    });
  };

  it('that is saved is answered as saved, with the lines that were put in, and its memories are queued', async () => {
    failTheAnswer();
    const { chat, memoryJobCount } = await withStrictRepositoryFailures(() => mapped({ createMemories: true }));
    expect(chat.messages.map((m) => m.content)).toEqual(['Is the lamp lit?', 'Since four.']);
    expect(memoryJobCount).toBeGreaterThan(0);
  });

  it('that is saved the older way is answered as saved too', async () => {
    failTheAnswer();
    const { chat } = await withStrictRepositoryFailures(() =>
      importLegacyChat({ chatData, characterId: sound.id, connectionProfileId: profileId } as never, repos()));
    expect(chat.messages).toHaveLength(2);
  });

  it('that is refused for its connection profile has made no character', async () => {
    const before = (await repos().characters.findAllRaw()).length;
    await expect(mapped({ defaultConnectionProfileId: crypto.randomUUID() })).rejects.toThrow('Default connection profile not found');
    expect(await repos().characters.findAllRaw()).toHaveLength(before);
  });

  const newcomer = { speakerName: 'Tobiah', isUser: true, mappingType: 'create_persona', entityName: 'Tobiah' };
  it.each([
    ['a character who is gone', () => [newcomer, { speakerName: 'Sound', isUser: false, mappingType: 'existing_character', entityId: crypto.randomUUID(), entityName: 'Sound', controlledBy: 'llm' }], 'Character not found: Sound'],
    ['a persona who is gone', () => [newcomer, { speakerName: 'Sound', isUser: false, mappingType: 'existing_persona', entityId: crypto.randomUUID(), entityName: 'Sound' }], 'not found: Sound'],
    ['a character whose vault cannot be read', () => [newcomer, { speakerName: 'Sound', isUser: false, mappingType: 'existing_character', entityId: broken.id, controlledBy: 'llm' }], /vault/i],
    ['having no AI-controlled character', () => [newcomer, { speakerName: 'Sound', isUser: false, mappingType: 'skip' }], 'At least one AI-controlled character must be mapped'],
    ['having one only at a seat that is the user\'s', () => [
      newcomer,
      { speakerName: 'Ada', isUser: true, mappingType: 'existing_character', entityId: sound.id, controlledBy: 'user' },
      { speakerName: 'Sound', isUser: false, mappingType: 'existing_character', entityId: sound.id, controlledBy: 'llm' },
    ], 'At least one AI-controlled character must be mapped'],
  ] as Array<[string, () => object[], string | RegExp]>)('that is refused for %s has made no character', async (_why, mappings, message) => {
    const before = (await repos().characters.findAllRaw()).length;
    await expect(mapped({ mappings: mappings() })).rejects.toThrow(message);
    expect(await repos().characters.findAllRaw()).toHaveLength(before);
  });

  it('that cannot be made because the roleplay template cannot be read has made no character', async () => {
    await updateInstanceSettings({ defaultRoleplayTemplateId: crypto.randomUUID() } as never);
    const before = (await repos().characters.findAllRaw()).length;
    damage('roleplay_templates');
    await expect(withStrictRepositoryFailures(() => mapped())).rejects.toThrow();
    expect(await repos().characters.findAllRaw()).toHaveLength(before);
  });
});
