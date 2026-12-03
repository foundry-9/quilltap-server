/**
 * Unit tests for the job → topic and write-batch → topic mappings.
 */

import { topicsForCompletedJob, topicsForWriteBatch } from '@/lib/realtime/job-topics';

describe('topicsForCompletedJob', () => {
  it('announces both the room list and the chat for an autonomous turn', () => {
    expect(topicsForCompletedJob('AUTONOMOUS_ROOM_TURN', { chatId: 'chat-1' })).toEqual([
      { topic: 'autonomousRooms' },
      { topic: 'chats', id: 'chat-1' },
    ]);
  });

  it('routes a story background to whichever owner the payload names', () => {
    expect(topicsForCompletedJob('STORY_BACKGROUND_GENERATION', { chatId: 'chat-1' })).toEqual([
      { topic: 'chats', id: 'chat-1' },
    ]);
    expect(topicsForCompletedJob('STORY_BACKGROUND_GENERATION', { projectId: 'proj-1' })).toEqual([
      { topic: 'projects', id: 'proj-1' },
    ]);
    expect(topicsForCompletedJob('STORY_BACKGROUND_GENERATION', {})).toEqual([]);
  });

  it('leaves the id off when the payload does not carry one', () => {
    expect(topicsForCompletedJob('TITLE_UPDATE', {})).toEqual([{ topic: 'chats' }]);
  });

  /**
   * Bug 128. Nothing announced a memory landing, so the Salon sidebar's count
   * — and the destructive button it labels — sat at whatever was true when the
   * tab opened. Every chat-scoped memory job carries `chatId` on its payload;
   * housekeeping is character-scoped and prunes across chats, so its hint has
   * to be collection-wide.
   */
  describe('memory jobs', () => {
    it.each([
      'MEMORY_EXTRACTION',
      'CARINA_MEMORY_EXTRACTION',
      'MEMORY_REGENERATE_CHAT',
    ])('scopes %s to the chat its payload names', (jobType) => {
      expect(topicsForCompletedJob(jobType, { chatId: 'chat-1' })).toEqual([
        { topic: 'memories', id: 'chat-1' },
      ]);
    });

    it('sweeps the namespace (and the vault mirror) for character-scoped maintenance', () => {
      expect(topicsForCompletedJob('MEMORY_MAINTENANCE', { characterId: 'char-1' })).toEqual([
        { topic: 'memories' },
        { topic: 'mountPoints' },
      ]);
    });
  });

  it('returns nothing for a job type with no entity worth announcing', () => {
    expect(topicsForCompletedJob('LLM_LOG_CLEANUP', {})).toEqual([]);
    expect(topicsForCompletedJob(undefined)).toEqual([]);
  });
});

describe('topicsForWriteBatch', () => {
  /**
   * Bug 128, the other half. `firstIdArg` returns a positional first argument
   * whenever it is a string, so a `memories` row in REPOSITORY_TOPICS would
   * publish `memories.delete(memoryId)`'s *memory* id under a topic every
   * subscriber filters by *chat* id. A hint that reaches nobody looks like
   * coverage, so the namespace stays out of the table on purpose.
   */
  it('never derives a memories hint from a repository write', () => {
    expect(topicsForWriteBatch([{ method: 'memories.delete', args: ['memory-1'] }])).toEqual([]);
  });

  it('derives the topic from the repository namespace', () => {
    expect(topicsForWriteBatch([{ method: 'chats.update', args: ['chat-1', {}] }])).toEqual([
      { topic: 'chats', id: 'chat-1' },
    ]);
  });

  it('reads an id out of an object-shaped payload', () => {
    expect(
      topicsForWriteBatch([{ method: 'docMountFiles.create', args: [{ mountPointId: 'mp-1' }] }]),
    ).toEqual([{ topic: 'mountPoints', id: 'mp-1' }]);
  });

  it('falls back to a collection-wide hint when no id is readable', () => {
    expect(topicsForWriteBatch([{ method: 'characters.updateMany', args: [42] }])).toEqual([
      { topic: 'characters' },
    ]);
  });

  it('deduplicates a batch that touches one row many times', () => {
    const writes = Array.from({ length: 200 }, () => ({
      method: 'chats.update',
      args: ['chat-1', {}],
    }));
    expect(topicsForWriteBatch(writes)).toEqual([{ topic: 'chats', id: 'chat-1' }]);
  });

  it('names the atlas topic for a document write under an Atlas/ folder', () => {
    const hints = topicsForWriteBatch([
      { method: 'docMountDocuments.upsert', args: [{ mountPointId: 'mp-1', relativePath: 'Atlas/Vehicles/Convertible.md' }] },
    ]);
    expect(hints).toContainEqual({ topic: 'atlas' });
  });

  it('does not name the atlas topic for a document outside Atlas/', () => {
    const hints = topicsForWriteBatch([
      { method: 'docMountDocuments.upsert', args: [{ mountPointId: 'mp-1', relativePath: 'Notes/Atlas of the world.md' }] },
    ]);
    expect(hints).not.toContainEqual({ topic: 'atlas' });
  });

  it('skips repository namespaces with no client-visible topic', () => {
    expect(topicsForWriteBatch([{ method: 'llmLogs.create', args: [{}] }])).toEqual([]);
  });

  it.each([
    ['inventory', 'Inventory/Pocket watch.md'],
    ['atlas', 'Atlas/Places/Egg.md'],
    ['disguises', 'Disguises/Butler.md'],
    ['wardrobe', 'Wardrobe/Tops/Waistcoat.md'],
  ])('names the %s topic for a document write under its folder', (topic, relativePath) => {
    const hints = topicsForWriteBatch([
      { method: 'docMountFileLinks.linkDocumentContent', args: [{ mountPointId: 'mp-1', relativePath }] },
    ]);
    expect(hints).toContainEqual({ topic });
  });

  it('matches a folder after a backslash or at the start of a bare string argument', () => {
    expect(topicsForWriteBatch([{ method: 'docMountFolders.create', args: ['Inventory/Hats'] }]))
      .toContainEqual({ topic: 'inventory' });
    expect(topicsForWriteBatch([{ method: 'docMountFolders.create', args: [{ path: 'Characters\\Wardrobe/Hats' }] }]))
      .toContainEqual({ topic: 'wardrobe' });
  });

  it('names the wardrobe topic for any wardrobe.* write, whatever its arguments', () => {
    expect(topicsForWriteBatch([{ method: 'wardrobe.wearItem', args: [{ chatId: 'c' }] }]))
      .toContainEqual({ topic: 'wardrobe' });
  });

  it('names no folder topic for a write outside the document stores, whatever its path', () => {
    const hints = topicsForWriteBatch([{ method: 'chats.update', args: ['chat-1', { note: 'Inventory/Atlas/' }] }]);
    expect(hints).toEqual([{ topic: 'chats', id: 'chat-1' }]);
  });

  it('emits the folder topics in table order, each once per batch', () => {
    const hints = topicsForWriteBatch([
      { method: 'docMountDocuments.upsert', args: [{ relativePath: 'Wardrobe/Hats/Bowler.md' }] },
      { method: 'docMountDocuments.upsert', args: [{ relativePath: 'Inventory/Key.md', also: 'Atlas/Door.md' }] },
      { method: 'docMountDocuments.upsert', args: [{ relativePath: 'Wardrobe/Hats/Topper.md' }] },
    ]);
    const folderTopics = ['inventory', 'atlas', 'disguises', 'wardrobe'];
    expect(hints.filter((h) => folderTopics.includes(h.topic))).toEqual([
      { topic: 'wardrobe' },
      { topic: 'inventory' },
      { topic: 'atlas' },
    ]);
  });

  it('serialises a write\'s arguments at most once, and not at all once every folder topic is seen', () => {
    const toJSON = jest.fn(() => 'Disguises/Butler.md');
    const stringify = jest.spyOn(JSON, 'stringify');
    try {
      topicsForWriteBatch([
        { method: 'docMountDocuments.upsert', args: [{ toJSON }] },
      ]);
      expect(toJSON).toHaveBeenCalledTimes(1);

      stringify.mockClear();
      topicsForWriteBatch([
        { method: 'docMountDocuments.upsert', args: ['Inventory/a', 'Atlas/b', 'Disguises/c', 'Wardrobe/d'] },
        { method: 'docMountDocuments.upsert', args: [{ huge: 'x'.repeat(10) }] },
      ]);
      expect(stringify).toHaveBeenCalledTimes(1);
    } finally {
      stringify.mockRestore();
    }
  });

  it('treats arguments that cannot be serialised as naming no folder', () => {
    const circular: Record<string, unknown> = { relativePath: 'Inventory/Key.md' };
    circular.self = circular;
    const hints = topicsForWriteBatch([{ method: 'docMountDocuments.upsert', args: [circular] }]);
    expect(hints).not.toContainEqual({ topic: 'inventory' });
  });
});
