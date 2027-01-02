/**
 * Unit tests for the realtime topic → query-key mapping.
 *
 * The behaviour that matters most is the one that looks like a non-feature:
 * an unrecognised topic must map to nothing at all. An older tab meeting a
 * newer server is the normal case after an upgrade, and a throw inside a
 * socket message handler would take the whole hub down.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { ALL_REALTIME_PREFIXES, queryKeysForTopic, type QueryKeyPrefix } from '@/lib/realtime/topic-map';
import { queryKeys } from '@/lib/query/keys';
import { REALTIME_TOPICS } from '@/lib/schemas/realtime.types';

describe('queryKeysForTopic', () => {
  it('maps every canonical topic to at least one query key', () => {
    for (const topic of REALTIME_TOPICS) {
      expect(queryKeysForTopic(topic).length).toBeGreaterThan(0);
    }
  });

  it('ignores an unknown topic instead of throwing', () => {
    expect(queryKeysForTopic('somethingTheServerLearnedLater')).toEqual([]);
    expect(queryKeysForTopic('')).toEqual([]);
  });

  it('drives both queue readouts from the jobs topic', () => {
    const keys = queryKeysForTopic('jobs');
    expect(keys).toContainEqual(queryKeys.system.jobs);
    expect(keys).toContainEqual(queryKeys.system.tasksQueue);
  });

  it('refreshes the lists that show whether a room is running on the autonomousRooms topic', () => {
    // Merge In reads `runState` from the chat list, so a Pause or a Stop has to reach it (#1234).
    const keys = queryKeysForTopic('autonomousRooms');
    expect(keys).toContainEqual(queryKeys.system.autonomousRooms);
    expect(keys).toContainEqual(queryKeys.chats.list({ includeAutonomous: true }));
  });

  it('scopes a document store change to that store, plus the store lists', () => {
    expect(queryKeysForTopic('mountPoints', 'mp-1')).toEqual([
      queryKeys.mountPoints.store('mp-1'),
      queryKeys.mountPoints.lists,
    ]);
    // A change to a store with no id reaches every list that follows a store's switch;
    // `topic-map-stores.test.ts` holds that list.
    expect(queryKeysForTopic('mountPoints')[0]).toEqual(queryKeys.mountPoints.all);
    // The store prefix reaches its listing and link lookups.
    expect(queryKeys.mountPoints.files('mp-1').slice(0, 3)).toEqual([...queryKeys.mountPoints.store('mp-1')]);
    expect(queryKeys.mountPoints.links('mp-1', 'a.md').slice(0, 3)).toEqual([...queryKeys.mountPoints.store('mp-1')]);
  });

  it('narrows to one row when the event carries an id', () => {
    expect(queryKeysForTopic('chats', 'chat-1')).toEqual([
      queryKeys.chats.detail('chat-1'),
      queryKeys.chats.state('chat-1'),
      queryKeys.chats.background('chat-1'),
      queryKeys.chats.gallery('chat-1'),
      queryKeys.chats.informs('chat-1'),
      queryKeys.chats.avatarTimeline('chat-1'),
      queryKeys.chats.disguiseLedger('chat-1'),
      queryKeys.chats.absentMentions('chat-1'),
      queryKeys.chats.cost('chat-1'),
      queryKeys.chats.atlasMentions('chat-1'),
      queryKeys.wardrobe.outfit('chat-1'),
      queryKeys.wardrobe.outfitSummary('chat-1'),
      queryKeys.wardrobe.histories('chat-1'),
      queryKeys.inventory.equipped('chat-1'),
      queryKeys.customTools.byChat('chat-1'),
      queryKeys.chats.scenarioSource('chat-1'),
    ]);
  });

  it('re-reads one scope\'s agent-run log, a chat\'s or the Workbench\'s', () => {
    expect(queryKeysForTopic('agentRuns', 'chat-1')).toEqual([queryKeys.agentRuns.scope('chat-1')]);
    expect(queryKeysForTopic('agentRuns', 'workbench')).toEqual([queryKeys.agentRuns.scope('workbench')]);
    expect(queryKeysForTopic('agentRuns')).toEqual([queryKeys.agentRuns.all]);
    // A reconnect has no idea which runs it missed.
    expect(ALL_REALTIME_PREFIXES).toContainEqual(queryKeys.agentRuns.all);
    expect(queryKeys.agentRuns.scope('chat-1').slice(0, 1)).toEqual([...queryKeys.agentRuns.all]);
  });

  it('re-resolves the chat\'s custom-tool roster on the chats topic', () => {
    // A gate on `inventory` (or the fact sheet) flips when the operator equips
    // something; the equip publishes `chats`, and without this row the wand and
    // the `/` commands kept the roster they loaded with until the tab remounted.
    expect(queryKeysForTopic('chats', 'chat-1')).toContainEqual(
      queryKeys.customTools.byChat('chat-1'),
    );
  });

  it('refreshes the Inventory dialog\'s lists, folders, archetype pickers and carried sets on the inventory topic', () => {
    // Every write through an Inventory location publishes it, and the dialog
    // leaves its own writes' refresh to it while the socket is up.
    expect(queryKeysForTopic('inventory')).toEqual([
      queryKeys.inventory.lists,
      queryKeys.inventory.folderLists,
      queryKeys.inventory.archetypeLists,
      queryKeys.inventory.equippedLists,
    ]);
  });

  it('refreshes the Atlas browser and every chat\'s thing chips on the atlas topic', () => {
    // Every write through an Atlas location publishes it; an edited entry
    // changes what a chip's popup says, in every chat.
    expect(queryKeysForTopic('atlas')).toEqual([
      queryKeys.atlas.lists,
      queryKeys.atlas.folderLists,
      queryKeys.atlas.overlapLists,
      // A card lorebook's offer counts what is not yet filed.
      queryKeys.atlas.cardLorebookLists,
      queryKeys.chats.atlasMentionLists,
    ]);
    // The chip prefix reaches every chat's chips.
    expect(queryKeys.chats.atlasMentions('chat-9').slice(0, 1)).toEqual([...queryKeys.chats.atlasMentionLists]);
    expect(queryKeys.atlas.list('general:', { includeArchived: false }).slice(0, 2)).toEqual([...queryKeys.atlas.lists]);
  });

  it('refreshes the wardrobe browser\'s lists and folder trees on the wardrobe topic', () => {
    // Every write through a wardrobe location publishes it, and the folder
    // hooks leave their own writes' refresh to it while the socket is up.
    expect(queryKeysForTopic('wardrobe')).toEqual([
      queryKeys.wardrobe.lists,
      queryKeys.wardrobe.folderLists,
    ]);
    // The prefixes reach every tier's list and folder tree.
    expect(queryKeys.wardrobe.folders('general:').slice(0, 2)).toEqual([...queryKeys.wardrobe.folderLists]);
  });

  it('refreshes what the cast carries on the chats topic (the Inventory)', () => {
    // An equip posts Pascal's line and publishes `chats`, so the Carrying-now
    // pane stays honest without a poll of its own.
    expect(queryKeysForTopic('chats', 'chat-1')).toContainEqual(queryKeys.inventory.equipped('chat-1'));
  });

  it('refreshes every outfit timeline in the chat on the chats topic', () => {
    // A tool call, or the parent's replay of a turn's history settle, publishes
    // `chats`; the prefix covers each character's History tab.
    expect(queryKeysForTopic('chats', 'chat-1')).toContainEqual(
      queryKeys.wardrobe.histories('chat-1'),
    );
    expect(queryKeys.wardrobe.history('chat-1', 'char-1').slice(0, 3)).toEqual(
      [...queryKeys.wardrobe.histories('chat-1')],
    );
  });

  it('refreshes the pending informs on the chats topic', () => {
    // Every event that changes a pending inform already publishes `chats`: the
    // post inserts the Host record, a consumed row rides the assistant-message
    // insert, and a cancel publishes the topic by hand. This row is what keeps
    // the composer chips honest without a poll of their own.
    expect(queryKeysForTopic('chats', 'chat-1')).toContainEqual(
      queryKeys.chats.informs('chat-1'),
    );
    expect(queryKeysForTopic('chats', 'other-chat')).not.toContainEqual(
      queryKeys.chats.informs('chat-1'),
    );
  });

  it('refreshes the worn outfit on the chats topic (bug 198)', () => {
    // A tool-driven wardrobe change lands as messages, which publish `chats`.
    expect(queryKeysForTopic('chats', 'chat-1')).toContainEqual(
      queryKeys.wardrobe.outfit('chat-1'),
    );
    expect(queryKeysForTopic('chats', 'chat-2')).not.toContainEqual(
      queryKeys.wardrobe.outfit('chat-1'),
    );
  });

  it('refreshes the chat gallery on the chats topic', () => {
    // The story-background and avatar jobs publish `{topic:'chats', id}` when
    // they finish, and that is the whole realtime path the gallery has — no
    // topic of its own, so this row is what keeps the count honest.
    expect(queryKeysForTopic('chats', 'chat-1')).toContainEqual(
      queryKeys.chats.gallery('chat-1'),
    );
    // A hint for another chat must not touch this one's gallery.
    expect(queryKeysForTopic('chats', 'chat-2')).not.toContainEqual(
      queryKeys.chats.gallery('chat-1'),
    );
  });

  it('sweeps the namespace when the event carries no id', () => {
    expect(queryKeysForTopic('chats')).toEqual([queryKeys.chats.all]);
    expect(queryKeysForTopic('characters')).toEqual([queryKeys.characters.all]);
  });

  /**
   * Bug 128. The `memories` id is a *chat* id, not a memory id — the Salon
   * sidebar's count is the only subscriber, and a memory's own id would mean
   * nothing to it.
   */
  it('narrows a memories event to the count for that chat', () => {
    expect(queryKeysForTopic('memories', 'chat-1')).toEqual([
      queryKeys.memories.chatCount('chat-1'),
    ]);
    expect(queryKeysForTopic('memories')).toEqual([queryKeys.memories.all]);
  });

  it('scopes character events to that character', () => {
    expect(queryKeysForTopic('characters', 'char-1')).toEqual([
      queryKeys.characters.detail('char-1'),
      queryKeys.characters.prompts('char-1'),
      queryKeys.characters.subprompts('char-1'),
      queryKeys.characters.photos('char-1'),
      queryKeys.characters.stats('char-1'),
      queryKeys.characters.lists,
    ]);
  });

  /**
   * #786. A rename, a new picture or a favourite mark changes what a list
   * shows, so a row hint must reach every character list, whatever its
   * filters, without sweeping the other characters' own queries.
   */
  it('reaches every character list from a row hint, and no other character', () => {
    const prefixes = queryKeysForTopic('characters', 'char-1').map((key) => JSON.stringify(key).slice(0, -1));
    const reached = (key: readonly unknown[]) => prefixes.some((prefix) => JSON.stringify(key).startsWith(prefix));

    expect(reached(queryKeys.characters.list())).toBe(true);
    expect(reached(queryKeys.characters.list({ controlledBy: 'user' }))).toBe(true);
    expect(reached(queryKeys.characters.detail('char-2'))).toBe(false);
  });

  it('reaches every character list from a collection-wide hint (a create or a delete)', () => {
    const prefixes = queryKeysForTopic('characters').map((key) => JSON.stringify(key).slice(0, -1));
    expect(prefixes.some((prefix) => JSON.stringify(queryKeys.characters.list()).startsWith(prefix))).toBe(true);
  });
});

describe('chat and project lists (#866)', () => {
  it('carries chatLists to the chat lists and to no open chat', () => {
    expect(queryKeysForTopic('chatLists')).toEqual([queryKeys.chats.lists]);
  });

  it('keeps a chats row hint, published on every message, away from the chat lists', () => {
    expect(queryKeysForTopic('chats', 'chat-1')).not.toContainEqual(queryKeys.chats.lists);
  });

  it('carries a project row hint to the lists and to that project\'s chat list', () => {
    const keys = queryKeysForTopic('projects', 'project-1');
    expect(keys).toContainEqual(queryKeys.projects.lists);
    expect(keys).toContainEqual(queryKeys.projects.chats('project-1'));
    expect(keys).not.toContainEqual(queryKeys.projects.chats('project-2'));
  });
});

describe('settings and profiles (#1064)', () => {
  const reaches = (topic: string, key: readonly unknown[]) =>
    queryKeysForTopic(topic).some((prefix) => prefix.every((part, at) => key[at] === part));

  it('carries a settings write to every settings read, and to no memory list', () => {
    const { all, ...reads } = queryKeys.settings;
    expect(all).toEqual(['settings']);
    for (const key of Object.values(reads)) expect(reaches('settings', key)).toBe(true);
    expect(reaches('settings', queryKeys.memories.recallConfig)).toBe(true);
    expect(reaches('settings', queryKeys.memories.consolidationConfig)).toBe(true);
    expect(reaches('settings', queryKeys.memories.extractionModeConfig)).toBe(true);
    expect(reaches('settings', queryKeys.memories.maintenanceConfig)).toBe(true);
    expect(reaches('settings', queryKeys.memories.extractionLimitsConfig)).toBe(true);
    // The job cap is read with the tasks queue.
    expect(reaches('settings', queryKeys.system.tasksQueue)).toBe(true);
    expect(reaches('settings', queryKeys.memories.list({ page: 1 }))).toBe(false);
  });

  it('carries a profile write to all three lists and what hangs under them', () => {
    expect(reaches('profiles', queryKeys.connectionProfiles.all)).toBe(true);
    expect(reaches('profiles', queryKeys.connectionProfiles.contextWindow('profile-1'))).toBe(true);
    expect(reaches('profiles', queryKeys.imageProfiles.sorted('char-1'))).toBe(true);
    expect(reaches('profiles', queryKeys.embeddingProfiles.all)).toBe(true);
    expect(reaches('profiles', queryKeys.settings.chat)).toBe(false);
  });

  it('re-reads the API keys with the profiles, so a new profile\'s new key is not reported missing', () => {
    expect(reaches('profiles', queryKeys.apiKeys.all)).toBe(true);
    // A reconnect re-reads both lists too.
    expect(ALL_REALTIME_PREFIXES).toContainEqual(queryKeys.apiKeys.all);
  });

  it('carries an API key write to the key list and to the profile lists, whose rows show the key (#1098)', () => {
    expect(reaches('apiKeys', queryKeys.apiKeys.all)).toBe(true);
    expect(reaches('apiKeys', queryKeys.connectionProfiles.all)).toBe(true);
    expect(reaches('apiKeys', queryKeys.imageProfiles.all)).toBe(true);
    expect(reaches('apiKeys', queryKeys.embeddingProfiles.all)).toBe(true);
    expect(reaches('apiKeys', queryKeys.settings.chat)).toBe(false);
  });
});

describe('ALL_REALTIME_PREFIXES', () => {
  it('covers every topic, so a reconnect catch-up misses nothing', () => {
    const serialized = ALL_REALTIME_PREFIXES.map((key) => JSON.stringify(key));
    for (const topic of REALTIME_TOPICS) {
      // Each topic's collection-wide keys must be reachable from a prefix in
      // the sweep list.
      const covered = queryKeysForTopic(topic).every((key) =>
        serialized.some((prefix) => JSON.stringify(key).startsWith(prefix.slice(0, -1))),
      );
      expect(covered).toBe(true);
    }
  });
});

/**
 * After a restore, an import or Delete All Data no row's own hint says enough,
 * so the topic `all` reads everything again (refactor 5.1, S6.P7).
 */
describe('the topic all', () => {
  const reaches = (key: readonly unknown[]) =>
    queryKeysForTopic('all').some((prefix) => prefix.every((part, at) => key[at] === part));

  it('is every prefix a reconnect reads again', () => {
    expect(queryKeysForTopic('all')).toEqual(ALL_REALTIME_PREFIXES);
  });

  it.each(Object.entries({
    'the history cards': queryKeys.histories.byOwner('project', 'p1'),
    'the close dividers of a chat': queryKeys.chats.sceneCloses('c1'),
    'the board of a round': queryKeys.chats.storytellerRound('c1'),
    'the inventory': queryKeys.inventory.list('t1', { includeArchived: false }),
    'what a chat carries': queryKeys.inventory.equipped('c1'),
    'the pictures of an object': queryKeys.inventory.images('i1'),
    'the atlas': queryKeys.atlas.list('t1', { includeArchived: false }),
    'the pictures of an atlas entry': queryKeys.atlas.images('a1'),
    'the disguises': queryKeys.disguises.list('t1', { includeArchived: false }),
    'the letters waiting for a disguise': queryKeys.disguises.heldMail('d1'),
    'the wardrobe': queryKeys.wardrobe.list('t1', { includeArchived: false }),
    'what a chat wears': queryKeys.wardrobe.outfit('c1'),
    'the groups': queryKeys.groups.list(),
    'the members of a group': queryKeys.groups.members('g1'),
    'the tags': queryKeys.tags.list(),
    'the prompt templates': queryKeys.promptTemplates.list(),
    'the roleplay templates': queryKeys.roleplayTemplates.all,
    'the scenarios': queryKeys.scenarios.everywhere(),
    'the API keys': queryKeys.apiKeys.all,
    'the LLM logs': queryKeys.llmLogs.recent(20),
  }))('reaches %s', (_what, key) => {
    expect(reaches(key)).toBe(true);
  });

  it('reaches every namespace of the query keys, but for those that hold nothing it can change', () => {
    // A list stands in for every argument: an id, a filter or a list of ids.
    const ANY = ['a'] as never;
    const keysOf = (namespace: object): readonly unknown[][] => Object.values(namespace).flatMap((entry: unknown) =>
      Array.isArray(entry) ? [entry]
        : typeof entry === 'function' ? [(entry as (...args: unknown[]) => unknown[])(ANY, ANY, ANY, ANY, ANY)]
          : []);
    const unreached = Object.entries(queryKeys)
      .filter(([, namespace]) => keysOf(namespace).some((key) => !reaches(key)))
      .map(([name]) => name);
    // Why each is left out stands over ALL_REALTIME_PREFIXES.
    expect(unreached.sort()).toEqual(['helpDocs', 'providerModels', 'system', 'wardrobe']);
    // Of the wardrobe, one read: the text that sits in an open editor.
    expect(keysOf(queryKeys.wardrobe).filter((key) => !reaches(key))).toEqual([queryKeys.wardrobe.instructions(ANY)]);
  });
});

/**
 * The Settings help page names what another window shows only after a reload.
 * It said so of the theme and the color mode after S6.P7 had made them follow.
 */
describe('what help/settings.md says does not reach another window', () => {
  // Each thing the page names, with the reads that show it.
  const WITHOUT_A_TOPIC: Record<string, QueryKeyPrefix> = {
    tags: queryKeys.tags.all,
    'roleplay templates': queryKeys.roleplayTemplates.all,
    prompts: queryKeys.promptTemplates.all,
    plugins: queryKeys.plugins.list(),
  };
  const page = readFileSync(join(process.cwd(), 'help/settings.md'), 'utf8');
  const named = /may not update in another window[^\n]*Examples are ([^.\n]+)\./
    .exec(page)?.[1]
    .split(/, (?:and )?| and /);

  it('is only what no topic but `all` reaches', () => {
    expect(named).toEqual(Object.keys(WITHOUT_A_TOPIC));
    const reached = Object.entries(WITHOUT_A_TOPIC).filter(([, key]) =>
      REALTIME_TOPICS.some((topic) => topic !== 'all'
        && queryKeysForTopic(topic).some((prefix) => prefix.every((part, at) => key[at] === part))));
    expect(reached).toEqual([]);
  });
});
