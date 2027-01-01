/**
 * What the jobs, the memory work and the histories make of a read that throws
 * (refactor 5.1, S1.P22), on a real instance:
 *
 * - a name or a pointer beside the work costs that detail and not the work;
 * - a failed read is never "nobody", "no provider" or "gone" where something is
 *   written or deleted by the answer.
 *
 * A character or project whose store is broken throws already, and so does any
 * read of a history. The other reads still answer empty when the database fails
 * them (`readFailure` is `'fallback'`); `asAfterTheFlip` runs the work as it
 * will be once they throw.
 */

jest.unmock('@/lib/file-storage/manager');
// An ES module Jest cannot load; the chat's code reaches it through the theme tools.
jest.mock('fontkit', () => ({}));
// No child is started, and no model or painter is asked anything.
jest.mock('@/lib/background-jobs/processor', () => ({
  ...jest.requireActual('@/lib/background-jobs/processor'),
  ensureProcessorRunning: jest.fn(),
}));
jest.mock('@/lib/services/scene-picture/prepare', () => ({ prepareScenePicture: jest.fn() }));
jest.mock('@/lib/services/dangerous-content/image-failover', () => ({
  ...jest.requireActual('@/lib/services/dangerous-content/image-failover'),
  generateImageWithConciergeFailover: jest.fn(),
}));
jest.mock('@/lib/profiles/resolve-api-key', () => ({
  ...jest.requireActual('@/lib/profiles/resolve-api-key'),
  resolveProfileApiKey: jest.fn(async () => ({ ok: true, apiKey: 'none' })),
}));
jest.mock('@/lib/memory/cheap-llm-tasks', () => ({
  ...jest.requireActual('@/lib/memory/cheap-llm-tasks'),
  updateSceneState: jest.fn(),
}));
jest.mock('@/lib/memory/cheap-llm-tasks/consolidation-tasks', () => ({
  ...jest.requireActual('@/lib/memory/cheap-llm-tasks/consolidation-tasks'),
  consolidateMemoryCluster: jest.fn(),
}));

import '../../../helpers/real-instance-mocks';
import sharp from 'sharp';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { readError } from '../../../helpers/sqlite-fault';
import { getRepositories } from '@/lib/repositories/factory';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { updateInstanceSettings } from '@/lib/instance-settings';
import { withStrictRepositoryFailures as asAfterTheFlip } from '@/lib/database/repositories/strict-failures';
import { writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { beginAutonomousRun } from '@/lib/background-jobs/handlers/autonomous-run-start';
import { handleSceneStateTracking } from '@/lib/background-jobs/handlers/scene-state-tracking';
import { handleStoryBackgroundGeneration } from '@/lib/background-jobs/handlers/story-background';
import { handleWardrobeOutfitAnnouncement } from '@/lib/background-jobs/handlers/wardrobe-announcement';
import { readHistoryView, startHistory } from '@/lib/history/manage';
import { historyStoreRefusal, resolveHistoryOwnerStore } from '@/lib/history/store';
import { applyNamePresenceCheck } from '@/lib/memory/admission/prepare';
import { buildExtractionContext } from '@/lib/memory/extraction/context';
import { supersedeStaleMemoriesOnHost } from '@/lib/memory/admission/staleness-writes';
import { consolidateMemoryCluster, validateConsolidationOutput } from '@/lib/memory/cheap-llm-tasks/consolidation-tasks';
import { updateSceneState } from '@/lib/memory/cheap-llm-tasks';
import { historiesInReach } from '@/lib/memory/recall/recent-history';
import { runMaintenance } from '@/lib/memory/maintenance/run';
import { generateImageWithConciergeFailover } from '@/lib/services/dangerous-content/image-failover';
import { prepareScenePicture } from '@/lib/services/scene-picture/prepare';
import { handleDeleteProject } from '@/server/routes/v1/projects/[id]/actions/project-crud';
import { handleEquipSlot } from '@/server/routes/v1/chats/[id]/actions/outfit';
import { handleRegenerateBackground } from '@/server/routes/v1/chats/[id]/actions/story-background';
import { handleDeleteGroup } from '@/server/routes/v1/groups/[id]/actions/group-crud';

jest.setTimeout(60_000);

let instance: RealInstance;
let mend: (() => void) | undefined;
const repos = () => getRepositories();
const ctx = () => ({ user: { id: SINGLE_USER_ID, name: 'Operator' }, repos: repos() }) as any;

let sound: any;
let broken: any;

const seat = (characterId: string, more: object = {}) => ({
  id: crypto.randomUUID(), type: 'CHARACTER', characterId, controlledBy: 'llm', displayOrder: 0, isActive: true, status: 'active',
  createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ...more,
});
const chatOf = (participants: object[], more: object = {}) =>
  repos().chats.create({ title: 'Kettle', contextSummary: null, tags: [], participants, ...more } as any);
const jobOf = (type: string, payload: object) => ({ id: crypto.randomUUID(), type, payload, attempts: 1, maxAttempts: 1 }) as any;
/** The task of this type that a request has just queued for the chat. */
const queued = async (type: string, chatId: string) =>
  (await repos().backgroundJobs.findAll()).find((job: any) => job.type === type && job.payload.chatId === chatId) as any;
const linesOf = async (chatId: string) =>
  (await repos().chats.getMessages(chatId)).filter((m: any) => m.type === 'message') as any[];

/** Damage a table for the rest of the test; `mend` puts it right. */
const damage = (table: string) => { mend = instance.breakTable(table); };

beforeAll(async () => {
  instance = await startRealInstance('failed-reads-in-jobs', { template: true });
  sound = await repos().characters.create({ name: 'Sound', controlledBy: 'llm' } as any);
  broken = await repos().characters.create({ name: 'Broken', controlledBy: 'llm' } as any);
  await writeDatabaseDocument(broken.characterDocumentMountPointId!, 'properties.json', '{ "title": oops');
  await expect(repos().characters.findById(broken.id)).rejects.toThrow();
}, 240_000);

afterEach(() => {
  mend?.();
  mend = undefined;
  jest.restoreAllMocks();
});
afterAll(async () => { await instance?.stop(); });

describe('a project or group is not deleted while its history cannot be read', () => {
  it('project', async () => {
    const project = await repos().projects.create({ name: 'Voyage', characterRoster: [], state: {} } as any);
    await startHistory('project', project.id, { sweepEnabled: true });
    const chat = await chatOf([seat(sound.id)], { projectId: project.id });
    damage('histories');
    expect((await handleDeleteProject(project.id, ctx())).status).toBe(500);
    mend!();
    mend = undefined;
    expect(await repos().projects.findByIdRaw(project.id)).not.toBeNull();
    expect((await repos().chats.findById(chat.id))!.projectId).toBe(project.id);

    // Asked again, it goes, and its history with it.
    expect((await handleDeleteProject(project.id, ctx())).status).toBe(200);
    expect(await repos().histories.findByOwner('project', project.id)).toBeNull();
  });

  it('group', async () => {
    const group = await repos().groups.create({ name: 'Crew' } as any);
    await startHistory('group', group.id, { sweepEnabled: true });
    await repos().groupCharacterMembers.addMember(group.id, sound.id);
    damage('histories');
    await expect(handleDeleteGroup(group.id, ctx())).rejects.toMatchObject({ code: 'READ_FAILED' });
    mend!();
    mend = undefined;
    expect(await repos().groups.findByIdRaw(group.id)).not.toBeNull();
    expect(await repos().groupCharacterMembers.findByGroupId(group.id)).toHaveLength(1);
  });

  it('the history of a project outlives a delete that fails after the read', async () => {
    const project = await repos().projects.create({ name: 'Passage', characterRoster: [], state: {} } as any);
    const history = await startHistory('project', project.id, { sweepEnabled: true });
    damage('doc_mount_link_subjects');
    expect((await handleDeleteProject(project.id, ctx())).status).toBe(500);
    expect(await repos().projects.findByIdRaw(project.id)).not.toBeNull();
    expect((await repos().histories.findByOwner('project', project.id))?.id).toBe(history.id);
  });

  it('the history of a group outlives a delete that fails after the read', async () => {
    const group = await repos().groups.create({ name: 'Watch' } as any);
    const history = await startHistory('group', group.id, { sweepEnabled: true });
    damage('group_character_members');
    // Today the repository answers 0 for a membership delete the database refused.
    await expect(asAfterTheFlip(() => handleDeleteGroup(group.id, ctx()))).rejects.toThrow();
    expect(await repos().groups.findByIdRaw(group.id)).not.toBeNull();
    expect((await repos().histories.findByOwner('group', group.id))?.id).toBe(history.id);
  });
});

describe('a name or a pointer beside the work', () => {
  it('a room that has begun its run is not reported as failed for a vault that cannot be read', async () => {
    const room = await chatOf([seat(sound.id), seat(broken.id)], { chatType: 'autonomous' });
    const runId = crypto.randomUUID();
    const result = await beginAutonomousRun({
      chatId: room.id, userId: SINGLE_USER_ID, runId, nowIso: new Date().toISOString(), startedBy: 'hand', onEnqueueFailure: 'error',
    });
    expect(result).toMatchObject({ ok: true, runId });
    expect((await linesOf(room.id)).at(-1).content).toContain('Sound and Broken');
  });

  it('a room that has begun its run is not reported as failed when nobody can be named', async () => {
    const room = await chatOf([seat(sound.id)], { chatType: 'autonomous' });
    // The table fails once the run is written: the turn is queued by then.
    const jobs = repos().backgroundJobs;
    const create = jobs.create.bind(jobs);
    jest.spyOn(jobs, 'create').mockImplementation(async (...args) => {
      const made = await create(...args);
      damage('characters');
      return made;
    });
    const result = await asAfterTheFlip(() => beginAutonomousRun({
      chatId: room.id, userId: SINGLE_USER_ID, runId: crypto.randomUUID(), nowIso: new Date().toISOString(), startedBy: 'hand', onEnqueueFailure: 'error',
    }));
    expect(result).toMatchObject({ ok: true });
    expect((await linesOf(room.id)).at(-1).content).toContain('Autonomous room run begun.');
  });

  it('a change of clothes is announced for a character whose vault cannot be read', async () => {
    const slots = { top: [], bottom: [], footwear: [], accessories: [] };
    const chat = await chatOf([seat(broken.id)], { equippedOutfit: { [broken.id]: slots } });
    // Asked for as the outfit dialog asks: an earlier read that failed would leave nothing to announce.
    const request = new Request('http://localhost/', { method: 'POST', body: JSON.stringify({ characterId: broken.id, mode: 'clear_slot', slot: 'top' }) });
    expect((await handleEquipSlot(request, chat.id, ctx())).status).toBe(200);
    await handleWardrobeOutfitAnnouncement(await queued('WARDROBE_OUTFIT_ANNOUNCEMENT', chat.id));
    expect((await linesOf(chat.id)).at(-1).content).toContain('Broken');
  });

  // The turn that queues this job leaves such a character out already, so the
  // payload here stands for a vault that broke while the job waited.
  it('the scene is tracked for the others when one vault breaks after the job was queued', async () => {
    const chat = await chatOf([seat(sound.id), seat(broken.id)]);
    await repos().chats.addMessage(chat.id, {
      id: crypto.randomUUID(), type: 'message', role: 'USER', content: 'The kettle sings.', createdAt: new Date().toISOString(), attachments: [],
    } as any);
    const profile = await repos().connections.create({ name: 'Scene', provider: 'OPENAI', modelName: 'model', parameters: {}, tags: [] } as any);
    jest.mocked(updateSceneState).mockResolvedValue({ success: true, result: { location: 'The galley', characters: [] } } as never);
    await handleSceneStateTracking(jobOf('SCENE_STATE_TRACKING', {
      chatId: chat.id, characterIds: [sound.id, broken.id], connectionProfileId: profile.id,
    }));
    expect(jest.mocked(updateSceneState).mock.calls[0][0].characters.map(c => c.characterName)).toEqual(['Sound']);
  });

  it('a history is shown, and recalled, when the store settings of its owner cannot be read', async () => {
    const project = await repos().projects.create({ name: 'Orchard', characterRoster: [], state: {} } as any);
    const history = await startHistory('project', project.id, { sweepEnabled: true });
    await writeDatabaseDocument(project.officialMountPointId!, 'properties.json', '{ "color": oops');
    await expect(repos().projects.findById(project.id)).rejects.toThrow();
    expect((await readHistoryView('project', project.id)).history!.id).toBe(history.id);
    expect((await historiesInReach({ characterId: sound.id, projectId: project.id })).map(h => h.name)).toContain('Orchard');
  });

  it('a group whose store settings cannot be read costs its members no history, its own or that of another group', async () => {
    const member = await repos().characters.create({ name: 'Isolde', controlledBy: 'llm' } as any);
    const groups = [];
    for (const name of ['Almanac Society', 'Bellringers']) {
      const group = await repos().groups.create({ name } as any);
      await startHistory('group', group.id, { sweepEnabled: true });
      await repos().groupCharacterMembers.addMember(group.id, member.id);
      groups.push(group);
    }
    await writeDatabaseDocument(groups[1].officialMountPointId!, 'properties.json', '{ "color": oops');
    await expect(repos().groups.findById(groups[1].id)).rejects.toThrow();
    expect((await historiesInReach({ characterId: member.id })).map(h => h.name))
      .toEqual(expect.arrayContaining(['Almanac Society', 'Bellringers']));
  });

  it('a painted backdrop stands in its chat when the project cannot be read', async () => {
    const project = await repos().projects.create({ name: 'Harbour', characterRoster: [], state: {} } as any);
    await writeDatabaseDocument(project.officialMountPointId!, 'properties.json', '{ "color": oops');
    await expect(repos().projects.findById(project.id)).rejects.toThrow();
    const profile = await repos().imageProfiles.create({ name: 'Painter', provider: 'OPENAI', modelName: 'painter', apiKeyId: crypto.randomUUID(), parameters: {}, tags: [] } as any);
    // Its own image profile: without one the request asks the project for its own, and fails there.
    const chat = await chatOf([seat(sound.id)], { projectId: project.id, imageProfileId: profile.id });
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#336699' } }).png().toBuffer();
    jest.mocked(prepareScenePicture).mockResolvedValue({
      ok: true,
      plan: { primaryImageProfile: profile, primaryImageKey: 'none', firstPrompt: 'A harbour', promptFor: async () => 'A harbour', forcedUnderstudy: false },
    } as never);
    jest.mocked(generateImageWithConciergeFailover).mockResolvedValue({
      result: { images: [{ data: png.toString('base64'), mimeType: 'image/png' }] }, profile, rerouted: false, trail: [], moderation: null,
    } as never);

    // Asked for as the Salon asks, so that every read before the job is made too.
    await updateInstanceSettings({ storyBackgroundsSettings: { enabled: true } } as any);
    expect((await handleRegenerateBackground(chat.id, chat, ctx())).status).toBe(200);
    await handleStoryBackgroundGeneration(await queued('STORY_BACKGROUND_GENERATION', chat.id));

    expect((await repos().chats.findById(chat.id))!.storyBackgroundImageId).toEqual(expect.any(String));
  });
});

describe('once a read that fails throws', () => {
  it('memories are not extracted from a cast that silently lost its characters', async () => {
    const profile = await repos().connections.create({ name: 'Model', provider: 'OPENAI', modelName: 'model', parameters: {}, tags: [] } as any);
    const chat = await chatOf([seat(sound.id)]);
    const build = () => asAfterTheFlip(() => buildExtractionContext(chat.id, SINGLE_USER_ID, {
      connectionProfile: profile, summaryReaders: () => ({ withheld: [] }),
    } as any));
    expect((await build()).cast.size).toBe(1);
    damage('characters');
    await expect(build()).rejects.toMatchObject({ code: 'READ_FAILED' });
  });

  it('one broken vault still costs an extraction that character alone', async () => {
    const profile = await repos().connections.create({ name: 'Model 2', provider: 'OPENAI', modelName: 'model', parameters: {}, tags: [] } as any);
    const chat = await chatOf([seat(sound.id), seat(broken.id)]);
    const built = await asAfterTheFlip(() => buildExtractionContext(chat.id, SINGLE_USER_ID, {
      connectionProfile: profile, summaryReaders: () => ({ withheld: [] }),
    } as any));
    expect([...built.cast.keys()]).toEqual([sound.id]);
  });

  it('a memory keeps the subject it was given when the chat it came from cannot be read', async () => {
    const wren = await repos().characters.create({ name: 'Wren', controlledBy: 'llm' } as any);
    const chat = await chatOf([seat(sound.id), seat(wren.id)]);
    const row = { characterId: sound.id, aboutCharacterId: wren.id, chatId: chat.id, source: 'AUTO', summary: 'The tinker', content: 'Pell mended the kettle.' } as any;
    // Read, the chat has nobody called Pell, so the text does not name the subject.
    expect((await asAfterTheFlip(() => applyNamePresenceCheck(row))).aboutCharacterId).toBe(sound.id);
    damage('chats');
    // Unread, it may be a disguise the subject wore there.
    expect((await asAfterTheFlip(() => applyNamePresenceCheck(row))).aboutCharacterId).toBe(wren.id);
  });

  it('near-duplicates are not folded on the scale of another provider', async () => {
    const run = () => asAfterTheFlip(() => runMaintenance({ characterId: sound.id, reason: 'manual', phases: ['fold-near-duplicates'] }));
    expect((await run()).phases.find(p => p.phase === 'fold-near-duplicates')).toMatchObject({ status: 'ran' });
    damage('embedding_profiles');
    await expect(run()).rejects.toMatchObject({ code: 'READ_FAILED' });
  });

  it('an entry of a history is not shown as gone, and its store not as refusing', async () => {
    const project = await repos().projects.create({ name: 'Survey', characterRoster: [], state: {} } as any);
    const history = await startHistory('project', project.id, { sweepEnabled: true });
    const store = (await resolveHistoryOwnerStore('project', project.id))!;
    await repos().historyFilings.create({
      historyId: history.id, kind: 'entry', origin: 'sweep', sceneCloseId: null, mountPointId: store.mountPointId, path: 'Knowledge/History/2026-11-02.md',
      runId: 'run-1', leads: [], sources: [], itemCount: 0, facts: [], proposedText: null, baseMtime: null, status: 'unreviewed',
      filedAt: '2026-11-02T00:00:00.000Z', settledAt: null,
    } as any);
    expect((await readHistoryView('project', project.id)).filings[0].documentPresent).toBe(false);

    const links = repos().docMountFileLinks;
    const findAt = links.findByMountPointAndPath.bind(links);
    jest.spyOn(links, 'findByMountPointAndPath').mockImplementation(async (mountPointId, path) => {
      if (path.endsWith('2026-11-02.md')) throw readError('doc_mount_file_links');
      return findAt(mountPointId, path);
    });
    expect((await readHistoryView('project', project.id)).filings[0].documentPresent).toBe(true);
    damage('doc_mount_points');
    await expect(asAfterTheFlip(() => historyStoreRefusal(store.mountPointId))).rejects.toMatchObject({ code: 'READ_FAILED' });
  });
});

describe('consolidation, once a read that fails throws', () => {
  let holder: any;
  let subject: any;
  let chat: any;
  const memories = () => repos().memories.findByCharacterId(holder.id);
  const digests = async () => (await memories()).filter(m => m.source === 'CONSOLIDATED');
  const run = () => asAfterTheFlip(() => runMaintenance(
    { characterId: holder.id, reason: 'manual', phases: ['consolidate'] },
    { now: new Date(Date.now() + 60 * 86_400_000) },
  ));
  /** One method fails, for the calls `when` picks, as it does when the database does not answer. */
  const fail = <T extends object>(repo: T, method: keyof T & string, when: (...args: any[]) => boolean = () => true) => {
    const real = (repo[method] as any).bind(repo);
    jest.spyOn(repo as any, method).mockImplementation(async (...args: any[]) => {
      if (when(...args)) throw readError(method);
      return real(...args);
    });
  };

  beforeEach(async () => {
    holder = await repos().characters.create({ name: 'Mara', controlledBy: 'llm' } as any);
    subject = await repos().characters.create({ name: 'Tobias', controlledBy: 'llm' } as any);
    chat = await chatOf([seat(holder.id), seat(subject.id)]);
    if ((await repos().connections.findAll()).length === 0) {
      await repos().connections.create({ name: 'Model', provider: 'OPENAI', modelName: 'model', parameters: {}, tags: [], isDefault: true } as any);
    }
    for (const n of [1, 2, 3]) {
      await repos().memories.create({
        characterId: holder.id, aboutCharacterId: subject.id, chatId: chat.id, content: `Tobias keeps chart ${n}.`, summary: `chart ${n}`,
        source: 'AUTO', importance: 0.5, embedding: new Float32Array([1, n / 1000, 0]), keywords: [], tags: [],
      } as any);
    }
    jest.mocked(consolidateMemoryCluster).mockReset().mockImplementation(async (input) => {
      const handles = input.members.map(m => m.handle);
      return {
        success: true,
        result: validateConsolidationOutput({
          digests: [{ content: 'Tobias keeps the charts.', summary: 'the charts', keywords: ['charts'], importance: 0.6, kind: 'semantic', memberIds: handles }],
          keepStandalone: [],
        }, handles),
      } as never;
    });
  });

  const fallbackOffered = () => jest.mocked(consolidateMemoryCluster).mock.calls[0][3]!.uncensoredFallback;

  it('folds the cluster, with somewhere to fail over to, when everything can be read', async () => {
    expect((await run()).consolidation!.stats.clustersAttempted).toBe(1);
    expect(fallbackOffered()).toBeDefined();
  });

  it('leaves the cluster for the next run when the chat its memories come from cannot be read', async () => {
    damage('chats');
    const { consolidation } = await run();
    // The chat may be Locked, and then its words go to no other provider.
    expect(consolidateMemoryCluster).not.toHaveBeenCalled();
    expect(consolidation!.clusters[0]).toMatchObject({ status: 'failed', error: expect.stringContaining('could not be read') });
    mend!();
    mend = undefined;
    await run();
    expect(consolidateMemoryCluster).toHaveBeenCalledTimes(1);
  });

  it('treats a chat whose row is damaged as Locked', async () => {
    getRawDatabase()!.prepare(`UPDATE chats SET createdAt = 'never' WHERE id = ?`).run(chat.id);
    await run();
    expect(consolidateMemoryCluster).toHaveBeenCalledTimes(1);
    expect(fallbackOffered()).toBeUndefined();
  });

  it('writes no digest about "an unnamed acquaintance" for a subject it could not read', async () => {
    fail(repos().characters, 'findById', id => id === subject.id);
    fail(repos().characters, 'findByIdRaw', id => id === subject.id);
    await expect(run()).rejects.toMatchObject({ code: 'READ_FAILED' });
    expect(consolidateMemoryCluster).not.toHaveBeenCalled();
  });

  it('does not run for a holder it could not read, or cluster on another provider\'s scale', async () => {
    fail(repos().characters, 'findById', id => id === holder.id);
    await expect(run()).rejects.toMatchObject({ code: 'READ_FAILED' });
    jest.restoreAllMocks();
    damage('embedding_profiles');
    await expect(run()).rejects.toMatchObject({ code: 'READ_FAILED' });
    expect(consolidateMemoryCluster).not.toHaveBeenCalled();
  });

  it('writes nothing of a digest when the links to its members cannot be read', async () => {
    fail(repos().memories, 'findIdsLinkingTo');
    await expect(run()).rejects.toMatchObject({ code: 'READ_FAILED' });
    expect(await digests()).toEqual([]);
  });

  it('moves no overtaken memory when the links to it cannot be read', async () => {
    const [stale, by] = await memories();
    fail(repos().memories, 'findIdsLinkingTo');
    const moves = [{ staleId: stale.id, supersededById: by.id }];
    await expect(supersedeStaleMemoriesOnHost({ characterId: holder.id, moves })).rejects.toMatchObject({ code: 'READ_FAILED' });
    // A cold row whose links were never re-aimed would keep them for good.
    expect((await memories()).find(m => m.id === stale.id)!.tier).toBe('hot');
  });
});
