/**
 * What a chat shows or tells beside its own lines, when that cannot be read
 * (refactor 5.1, S1.P20): a character's vault, a project's store, a table that
 * a page or a prompt only decorates with. The chat goes on without it. What
 * decides something still fails. A real instance.
 *
 * `strictly` runs a call with every finder throwing for a failed read, as they
 * all will once S1.P24 to S1.P27 have flipped them.
 */

jest.unmock('@/lib/auth/session');
jest.unmock('@/lib/file-storage/character-vault-bridge');
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
// An ES module the turn's imports reach, which this suite cannot load.
jest.mock('fontkit', () => ({}));
jest.mock('@/lib/services/markdown-render-html', () => ({ renderMarkdownHtml: async (text: string) => text }));

import '../../../helpers/real-instance-mocks';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { postProsperoOpening } from '@/lib/chat/opening/staff';
import { withStrictRepositoryFailures as strictly } from '@/lib/database/repositories/strict-failures';
import { ensureBuiltInStores } from '@/lib/mount-index/built-in-stores';
import { writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { getRepositories } from '@/lib/repositories/factory';
import { fileClose, scopesOnOffer } from '@/lib/scene-close/service';
import { loadChatLedgerView } from '@/lib/scene-close/stretch';
import type { MessageEvent } from '@/lib/schemas/types';
import { enrichChatsForList, enrichParticipantDetail, enrichParticipantSummary } from '@/lib/services/chat-enrichment.service';
import { handleSendMessage } from '@/lib/services/chat-message/orchestrator.service';
import { getRoleplayTemplate } from '@/lib/services/chat-message/participant-resolver.service';
import { resolveUserIdentity } from '@/lib/services/chat-message/user-identity-resolver.service';
import { postLanternImageNotification } from '@/lib/services/lantern-notifications/writer';
import { loadProsperoProjectContext } from '@/lib/services/prospero-notifications/writer';
import { getChatCostBreakdown } from '@/lib/services/cost-estimation.service';
import { prepareScenePicture } from '@/lib/services/scene-picture/prepare';
import { handleGet as chatGet } from '@/server/routes/v1/chats/[id]/handlers/get';

let instance: RealInstance;
let profileId: string;
let sound: { id: string; name: string };
let broken: { id: string; name: string };
let brokenProject: { id: string };

const repos = () => getRepositories();
const seat = (characterId: string, controlledBy: 'llm' | 'user' = 'llm', displayOrder = 0) => ({
  id: crypto.randomUUID(), type: 'CHARACTER', characterId, controlledBy, displayOrder, isActive: true, status: 'active',
  connectionProfileId: controlledBy === 'llm' ? profileId : null, hasHistoryAccess: true,
  createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
});
const chatOf = (participants: object[], over: object = {}) =>
  repos().chats.create({ title: 'The Kettle', participants, tags: [], contextSummary: null, ...over } as never);
const get = (chatId: string, query = '') => chatGet(
  new Request(`http://localhost/api/v1/chats/${chatId}${query}`),
  { user: { id: SINGLE_USER_ID, name: 'Operator' }, repos: repos() } as never,
  chatId,
);
const staffRows = async (chatId: string) =>
  (await repos().chats.getMessages(chatId)).filter((m): m is MessageEvent => m.type === 'message');
const say = (chatId: string, participantId: string, content: string) => {
  const id = crypto.randomUUID();
  return repos().chats.addMessage(chatId, {
    type: 'message', id, role: 'ASSISTANT', content, participantId, attachments: [], createdAt: new Date().toISOString(),
  } as never).then(() => id);
};

beforeAll(async () => {
  instance = await startRealInstance('unreadable-beside-a-chat', { template: true });
  const key = await repos().connections.createApiKey({
    label: 'Bench key', provider: 'OPENAI', key_value: 'not-a-key', isActive: true, lastUsed: null,
  } as never);
  profileId = (await repos().connections.create({
    name: 'Bench', provider: 'OPENAI', modelName: 'bench', isDefault: true, apiKeyId: key.id, parameters: {}, tags: [],
  } as never)).id;
  sound = await repos().characters.create({ name: 'Perpetua', firstMessage: 'The kettle is on.' } as never);
  const made = await repos().characters.create({ name: 'Osric', controlledBy: 'user' } as never);
  await writeDatabaseDocument(made.characterDocumentMountPointId!, 'properties.json', '{ "title": oops');
  broken = made;
  const project = await repos().projects.create({ name: 'The Voyage', state: {} } as never);
  await writeDatabaseDocument(project.officialMountPointId!, 'properties.json', '{ "color": oops');
  brokenProject = project;
  // The premise: a read of either by itself does fail.
  await expect(repos().characters.findById(broken.id)).rejects.toThrow();
  await expect(repos().projects.findById(brokenProject.id)).rejects.toThrow();
}, 240_000);
afterAll(async () => { await instance?.stop(); });

describe('a seat whose vault cannot be read', () => {
  it('does not keep the chat from opening', async () => {
    const chat = await chatOf([seat(sound.id), seat(broken.id, 'user', 1)]);
    const res = await get(chat.id);
    expect(res.status).toBe(200);
    const { participants } = ((await res.json()) as any).chat;
    expect(participants.map((p: any) => p.character?.name ?? null)).toEqual([sound.name, null]);
  });

  it('does not keep the document picker from opening, and its vault is there by name', async () => {
    const chat = await chatOf([seat(sound.id), seat(broken.id, 'user', 1)], { projectId: brokenProject.id });
    const stores = await get(chat.id, '?action=accessible-stores');
    expect(stores.status).toBe(200);
    const picker = (await stores.json()) as any;
    expect(picker.stores.filter((s: any) => s.characterId).map((s: any) => s.label)).toEqual([sound.name, broken.name]);
    expect(picker.projectLibrary?.mountPointId).toBe((await repos().projects.findByIdRaw(brokenProject.id))!.officialMountPointId);
  });

  it('does not keep the list of albums from opening, and its vault is there by name', async () => {
    const chat = await chatOf([seat(sound.id), seat(broken.id, 'user', 1)], { projectId: brokenProject.id });
    const albums = await get(chat.id, '?action=photo-albums');
    expect(albums.status).toBe(200);
    const listed = ((await albums.json()) as any).albums;
    expect(listed.filter((a: any) => a.kind === 'character').map((a: any) => a.name)).toEqual([sound.name, broken.name]);
    expect(listed.map((a: any) => a.kind)).toContain('project');
  });

  it('is not left out of a picture of the scene: none is made without its depiction guidelines', async () => {
    const chat = await chatOf([seat(sound.id), seat(broken.id, 'user', 1)]);
    await expect(prepareScenePicture({
      chat,
      imageProfile: { id: crypto.randomUUID(), name: 'Easel', provider: 'OPENAI', modelName: 'easel', parameters: {}, tags: [] } as never,
      imageApiKey: '',
      characterIds: [sound.id, broken.id],
    })).rejects.toMatchObject({ name: 'ImageGuidanceUnreadableError' });
  });

  it('does not fail the answer to a change of the cast', async () => {
    const summary = await enrichParticipantSummary(seat(broken.id) as never, repos());
    expect(summary).toMatchObject({ status: 'active', character: null });
  });

  it('is still told of by its name, and not taken for the one other character the person plays', async () => {
    const other = await repos().characters.create({ name: 'Leocadia', controlledBy: 'user' } as never);
    const chat = await chatOf([seat(sound.id), seat(broken.id, 'user', 1)]);
    try {
      expect(await resolveUserIdentity(repos(), SINGLE_USER_ID, chat)).toEqual({
        name: broken.name, description: '', characterId: broken.id, source: 'chat-participant',
      });
    } finally {
      await repos().characters.delete(other.id);
    }
  });
});

describe('a project whose store cannot be read', () => {
  it('does not end the turns of its chats', async () => {
    const chat = await chatOf([seat(sound.id)], { projectId: brokenProject.id });
    await repos().chats.setOpeningState(chat.id, 'done');
    const stream = await handleSendMessage(repos(), chat.id, SINGLE_USER_ID, { continueMode: true, purpose: 'opening' } as never);
    const frames = await new Response(stream).text();
    expect(frames).not.toContain('"kind":"error"');
    expect((await staffRows(chat.id)).map((m) => m.content)).toContain('The kettle is on.');
    // She is alone, so the chain gives her a composed turn as well. It gets as
    // far as the provider, which this suite does not have.
    expect(frames).toContain('"stage":"sending"');
  });

  it('costs the opening briefing the project and not the general store', async () => {
    expect(await loadProsperoProjectContext(brokenProject.id)).toBeNull();
    await ensureBuiltInStores();
    const chat = await chatOf([seat(sound.id)], { projectId: brokenProject.id });
    await postProsperoOpening(repos(), chat, { resuming: false } as never);
    expect((await staffRows(chat.id)).map((m) => m.systemKind)).toContain('general-context');
  });

  it('does not lose the notice of a picture, when the chat itself asks for one', async () => {
    const chat = await chatOf([seat(sound.id)], { projectId: brokenProject.id, alertCharactersOfLanternImages: true });
    await postLanternImageNotification({ chatId: chat.id, linkId: crypto.randomUUID(), kind: { kind: 'background' } } as never);
    expect((await staffRows(chat.id)).map((m) => m.systemSender)).toEqual(['lantern']);
  });
});

describe('a group whose store cannot be read', () => {
  it('is still offered by name when a scene is closed, beside the others', async () => {
    const group = await repos().groups.create({ name: 'The Lamplighters' } as never);
    await repos().groupCharacterMembers.addMember(group.id, sound.id);
    await writeDatabaseDocument(group.officialMountPointId!, 'properties.json', '{ "color": oops');
    await expect(repos().groups.findById(group.id)).rejects.toThrow();
    const chat = await chatOf([seat(sound.id)]);
    const offers = await scopesOnOffer(await loadChatLedgerView(chat.id), [sound.id]);
    expect(offers.map((o) => o.label)).toEqual(['Group: The Lamplighters', 'Quilltap General']);
    expect(offers[0].refusal).toBeNull();
  });
});

describe('a table that cannot be read', () => {
  const broke = async <T>(table: string, run: () => Promise<T>): Promise<T> => {
    const mend = instance.breakTable(table);
    try {
      return await strictly(run);
    } finally {
      mend();
    }
  };

  it.each(['projects', 'memories', 'conversation_chunks'])('%s: the chats are still listed', async (table) => {
    const chat = await chatOf([seat(sound.id)], { tags: [crypto.randomUUID()], projectId: brokenProject.id });
    const [listed] = await broke(table, () => enrichChatsForList([chat], repos()));
    expect(listed.participants[0].character?.name).toBe(sound.name);
  });

  it.each(['tags', 'characters'])('%s: the list fails, because the tags of a chat and of its characters decide whether it is hidden', async (table) => {
    const chat = await chatOf([seat(sound.id)], { tags: [crypto.randomUUID()] });
    await expect(broke(table, () => enrichChatsForList([chat], repos()))).rejects.toMatchObject({ code: 'READ_FAILED' });
  });

  it('connection_profiles: the seat is still shown', async () => {
    const detail = await broke('connection_profiles', () => enrichParticipantDetail(seat(sound.id) as never, repos()));
    expect(detail).toMatchObject({ character: { name: sound.name }, connectionProfile: null });
  });

  it('roleplay_templates: the turn goes on without one', async () => {
    const chat = await chatOf([seat(sound.id)], { roleplayTemplateId: crypto.randomUUID() });
    expect(await broke('roleplay_templates', () => getRoleplayTemplate(repos(), chat))).toBeNull();
  });

  it('embedding_profiles: a close queues its memories, and does not say that no profile is set', async () => {
    const chat = await chatOf([seat(sound.id)]);
    const through = await say(chat.id, chat.participants[0].id, 'I left the key at the mill.');
    const result = await broke('embedding_profiles', () => fileClose(chat.id, {
      throughMessageId: through,
      title: 'The mill',
      items: [{ lead: 'The key', text: 'Perpetua left the key at the mill.', worldChange: null, witnessCharacterIds: [sound.id], scopes: [] }],
      standing: [],
    } as never));
    expect(result).toMatchObject({ memoriesQueued: true, memoryNote: null });
  });

  it('chats: a chat that cannot be read is not one that cost nothing', async () => {
    const chat = await chatOf([seat(sound.id)]);
    await expect(broke('chats', () => getChatCostBreakdown(chat.id))).rejects.toMatchObject({ code: 'READ_FAILED' });
  });
});
