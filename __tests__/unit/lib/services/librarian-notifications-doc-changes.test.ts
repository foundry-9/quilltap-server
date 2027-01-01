/**
 * Unit tests for the character-initiated document-change announcements added to
 * the Librarian notifications writer: content writes (create/edit), moves,
 * copies, and blob uploads. Pins the systemKind labels chosen from the acting
 * origin, the empty-diff skip, and the truncation of large bodies/diffs.
 */

import { describe, it, expect, beforeEach } from '@jest/globals';

// ---------------------------------------------------------------------------
// Module mocks — must precede the subject import.
// ---------------------------------------------------------------------------

jest.mock('@/lib/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

// The writer transitively imports the markdown frontmatter parser (via the
// character_read suppression helpers), which builds a service logger at load.
jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}));

jest.mock('@/lib/repositories/factory', () => {
  const addMessage = jest.fn();
  const findById = jest.fn();
  const chats = { findById, addMessage };
  // The stores an announcement names a reference from.
  const stores = [{ id: '11111111-1111-4111-8111-111111111111', name: 'Novel', formerNames: ['Novel Drafts'] }];
  const docMountPoints = {
    findAll: jest.fn(async () => stores),
    readEvery: jest.fn(async () => ({ rows: stores, skipped: [] })),
  };
  return { getRepositories: () => ({ disguiseTimeline: { findByChatId: async () => [] }, chats, docMountPoints }) };
});

import {
  postLibrarianWriteAnnouncement,
  postLibrarianEditRefusedAnnouncement,
  postLibrarianChangesLostAnnouncement,
  postLibrarianMoveAnnouncement,
  postLibrarianCopyAnnouncement,
  postLibrarianBlobWriteAnnouncement,
  postLibrarianDeleteAnnouncement,
  contentHiddenFromCharacters,
} from '@/lib/services/librarian-notifications/writer';
import { getRepositories } from '@/lib/repositories/factory';

const repos = getRepositories();
const addMessage = repos.chats.addMessage as jest.Mock;
const findById = repos.chats.findById as jest.Mock;

const byCharacter = { kind: 'by-character' as const, characterName: 'Beatrice' };
const byUser = { kind: 'by-user' as const };

/** Pull the persisted message off the most recent addMessage call. */
function lastMessage() {
  const call = addMessage.mock.calls[addMessage.mock.calls.length - 1];
  return call[1] as { systemSender: string; systemKind: string; content: string; opaqueContent: string };
}

describe('Librarian doc-change announcements', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    findById.mockResolvedValue({ id: 'c-1' });
  });

  it('write/created → created-by-character, reports contents + uri', async () => {
    await postLibrarianWriteAnnouncement({
      chatId: 'c-1',
      displayTitle: 'Notes.md',
      uri: 'qtap://self/Notes.md',
      scope: 'document_store',
      mountPoint: 'self',
      origin: byCharacter,
      change: { kind: 'created', body: '# Title\n\nFresh prose.' },
    });
    expect(addMessage).toHaveBeenCalledTimes(1);
    const msg = lastMessage();
    expect(msg.systemSender).toBe('librarian');
    expect(msg.systemKind).toBe('created-by-character');
    expect(msg.content).toContain('Fresh prose.');
    expect(msg.content).toContain('qtap://self/Notes.md');
    expect(msg.opaqueContent).toContain('Document created: "Notes.md"');
  });

  it('write/created with by-user origin → created-by-user', async () => {
    await postLibrarianWriteAnnouncement({
      chatId: 'c-1',
      displayTitle: 'Notes.md',
      uri: 'qtap://self/Notes.md',
      scope: 'document_store',
      mountPoint: 'self',
      origin: byUser,
      change: { kind: 'created', body: 'x' },
    });
    expect(lastMessage().systemKind).toBe('created-by-user');
  });

  it('an edit that was not saved is told under the store\'s current name, and never for a hidden document', async () => {
    const refused = {
      chatId: 'c-1', displayTitle: 'Plan.md', filePath: 'Drafts/Plan.md',
      mountPoint: '11111111-1111-4111-8111-111111111111',
    };
    await postLibrarianEditRefusedAnnouncement({ ...refused, hiddenFromCharacters: true });
    expect(addMessage).not.toHaveBeenCalled();

    await postLibrarianEditRefusedAnnouncement(refused);
    const msg = lastMessage();
    expect(msg.systemKind).toBe('edit-refused');
    expect(msg.content).toContain('"Plan.md" in the document store "Novel"');
    expect(msg.content).toContain('qtap://Novel/Drafts/Plan.md');
    expect(msg.opaqueContent).toMatch(/^Edit not saved: .*Read the document again/);

    await postLibrarianEditRefusedAnnouncement({ ...refused, reason: 'gone' });
    const gone = lastMessage();
    expect(gone.systemKind).toBe('edit-refused');
    expect(gone.content).toContain('"Plan.md" in the document store "Novel"');
    expect(gone.content).toContain('qtap://Novel/Drafts/Plan.md');
    expect(gone.opaqueContent).toMatch(/^Edit not saved: .*deleted, renamed or moved in the meantime\. Nothing was written/);
    expect(gone.opaqueContent).not.toContain('kept as it was');

    await postLibrarianEditRefusedAnnouncement({ ...refused, reason: 'taken' });
    const taken = lastMessage();
    expect(taken.systemKind).toBe('edit-refused');
    expect(taken.content).toContain('"Plan.md" in the document store "Novel"');
    expect(taken.content).toContain('qtap://Novel/Drafts/Plan.md');
    expect(taken.opaqueContent).toMatch(/^File not saved: .*someone else had put a file at the same path.*kept as it was/);

    await postLibrarianEditRefusedAnnouncement({ ...refused, reason: 'unmoved', stillAt: 'Drafts/Old.md' });
    const unmoved = lastMessage();
    expect(unmoved.systemKind).toBe('edit-refused');
    for (const text of [unmoved.content, unmoved.opaqueContent]) {
      expect(text).toContain('"Plan.md"');
      expect(text).toContain('qtap://Novel/Drafts/Plan.md');
      expect(text).toContain('qtap://Novel/Drafts/Old.md');
    }
    expect(unmoved.opaqueContent).toMatch(/^File not moved: .*still at its old path/);

    await postLibrarianEditRefusedAnnouncement({ ...refused, reason: 'unmoved', stillAt: 'Old', isFolder: true });
    expect(lastMessage().opaqueContent).toMatch(/^Folder not moved: .*still at its old path \(qtap:\/\/Novel\/Old/);

    await postLibrarianEditRefusedAnnouncement({ ...refused, reason: 'kept' });
    expect(lastMessage().content).toContain('qtap://Novel/Drafts/Plan.md');
    expect(lastMessage().opaqueContent).toMatch(/^File not saved: .*that move was not made\. The older file is still there/);

    await postLibrarianEditRefusedAnnouncement({ ...refused, reason: 'shut' });
    expect(lastMessage().opaqueContent).toMatch(/^Change not saved: .*This is about that change only/);
    for (const text of [lastMessage().content, lastMessage().opaqueContent]) {
      // A delete of the same turn may have been made (S10.P8), and the room does not learn that anyone is archived.
      expect(text).not.toMatch(/Nothing in it was changed|Everything within stands|archive/i);
    }

    await postLibrarianEditRefusedAnnouncement({ ...refused, reason: 'lost', movedTo: 'Archive/Plan.md' });
    const lost = lastMessage();
    expect(lost.systemKind).toBe('edit-refused');
    for (const text of [lost.content, lost.opaqueContent]) {
      expect(text).toContain('"Plan.md" ');
      expect(text).toContain('qtap://Novel/Drafts/Plan.md');
      expect(text).toContain('qtap://Novel/Archive/Plan.md');
    }
    expect(lost.opaqueContent).toMatch(/^File not moved: .*had been deleted in the meantime\. The document is not at the new path/);
    expect(lost.opaqueContent).not.toMatch(/not saved/);
    await postLibrarianEditRefusedAnnouncement({ ...refused, reason: 'lost', movedTo: 'Archive/Plan.md', editLost: true });
    expect(lastMessage().content).toContain('perished along with it');
    expect(lastMessage().opaqueContent).toContain('An edit to the deleted document announced earlier was not saved either.');
    await postLibrarianEditRefusedAnnouncement({ ...refused, reason: 'lost', movedTo: 'Archive/Plan.md', newPathFilled: true });
    const filled = lastMessage();
    for (const text of [filled.content, filled.opaqueContent]) {
      expect(text).toContain('qtap://Novel/Drafts/Plan.md');
      expect(text).toContain('qtap://Novel/Archive/Plan.md');
      expect(text).not.toMatch(/Do not use either path|not at the new path|not to be found at the new address|send nobody/);
    }
    expect(filled.opaqueContent).toMatch(/The file now at the new path .* was put there separately\. It is saved and can be used/);
  });

  it('a turn none of whose document changes were saved is told of in one note that names no document', async () => {
    await postLibrarianChangesLostAnnouncement({ chatId: 'c-1' });
    expect(addMessage).toHaveBeenCalledTimes(1);
    const msg = lastMessage();
    expect(msg.systemKind).toBe('edit-refused');
    expect(msg.opaqueContent).toMatch(/^Document changes not saved: none of the changes/);
  });

  it('write/edited with a real diff → edited-by-character, embeds the diff', async () => {
    await postLibrarianWriteAnnouncement({
      chatId: 'c-1',
      displayTitle: 'Notes.md',
      uri: 'qtap://self/Notes.md',
      scope: 'document_store',
      mountPoint: 'self',
      origin: byCharacter,
      change: { kind: 'edited', diff: '--- a/Notes.md\n+++ b/Notes.md\n@@ -1 +1 @@\n-old\n+new' },
    });
    expect(addMessage).toHaveBeenCalledTimes(1);
    const msg = lastMessage();
    expect(msg.systemKind).toBe('edited-by-character');
    expect(msg.content).toContain('+new');
  });

  it('write/edited with an empty diff is silent (no message persisted)', async () => {
    const result = await postLibrarianWriteAnnouncement({
      chatId: 'c-1',
      displayTitle: 'Notes.md',
      uri: 'qtap://self/Notes.md',
      scope: 'document_store',
      mountPoint: 'self',
      origin: byCharacter,
      change: { kind: 'edited', diff: '   \n  ' },
    });
    expect(result).toBeNull();
    expect(addMessage).not.toHaveBeenCalled();
  });

  it('caps a very large created body with a truncation notice naming the uri', async () => {
    const body = Array.from({ length: 400 }, (_, i) => `line ${i}`).join('\n');
    await postLibrarianWriteAnnouncement({
      chatId: 'c-1',
      displayTitle: 'Big.md',
      uri: 'qtap://self/Big.md',
      scope: 'document_store',
      mountPoint: 'self',
      origin: byCharacter,
      change: { kind: 'created', body },
    });
    const msg = lastMessage();
    expect(msg.content).toContain('[truncated');
    expect(msg.content).toContain('qtap://self/Big.md');
    expect(msg.content).not.toContain('line 399');
  });

  it('move → moved-by-character with both addresses', async () => {
    await postLibrarianMoveAnnouncement({
      chatId: 'c-1',
      oldDisplayTitle: 'old.md',
      newDisplayTitle: 'new.md',
      oldUri: 'qtap://self/old.md',
      newUri: 'qtap://self/sub/new.md',
      scope: 'document_store',
      mountPoint: 'self',
      origin: byCharacter,
      isFolder: false,
    });
    const msg = lastMessage();
    expect(msg.systemKind).toBe('moved-by-character');
    expect(msg.content).toContain('qtap://self/old.md');
    expect(msg.content).toContain('qtap://self/sub/new.md');
  });

  it('copy → copied-by-character naming source/dest stores', async () => {
    await postLibrarianCopyAnnouncement({
      chatId: 'c-1',
      sourceDisplayTitle: 'a.md',
      destDisplayTitle: 'a.md',
      sourceMountPoint: 'Library',
      destMountPoint: 'Archive',
      sourceUri: 'qtap://Library/a.md',
      destUri: 'qtap://Archive/a.md',
      origin: byCharacter,
    });
    const msg = lastMessage();
    expect(msg.systemKind).toBe('copied-by-character');
    expect(msg.content).toContain('Archive');
  });

  it('blob write → blob-written-by-character with mime/size/uri', async () => {
    await postLibrarianBlobWriteAnnouncement({
      chatId: 'c-1',
      displayTitle: 'sketch.webp',
      uri: 'qtap://self/photos/sketch.webp',
      mountPoint: 'self',
      mimeType: 'image/webp',
      sizeBytes: 4096,
      origin: byCharacter,
    });
    const msg = lastMessage();
    expect(msg.systemKind).toBe('blob-written-by-character');
    expect(msg.content).toContain('image/webp');
    expect(msg.content).toContain('qtap://self/photos/sketch.webp');
  });

  // -------------------------------------------------------------------------
  // character_read:false suppression — a hidden document must never be the
  // subject of an announcement (it would leak existence/contents to characters).
  // -------------------------------------------------------------------------
  describe('a store is announced by the name it carries now', () => {
    const base = {
      chatId: 'c-1',
      displayTitle: 'ch1.md',
      filePath: 'ch1.md',
      scope: 'document_store' as const,
      origin: byUser,
    };

    it('turns the id a chat_documents row records into the store name and a readable address', async () => {
      await postLibrarianDeleteAnnouncement({ ...base, mountPoint: '11111111-1111-4111-8111-111111111111' });
      const msg = lastMessage();
      expect(msg.content).toContain('the document store "Novel"');
      expect(msg.content).toContain('qtap://Novel/ch1.md');
      expect(msg.content).not.toContain('11111111');
      expect(msg.opaqueContent).toContain('qtap://Novel/ch1.md');
    });

    it('turns a name the store has given up into its current one', async () => {
      await postLibrarianDeleteAnnouncement({ ...base, mountPoint: 'novel drafts' });
      expect(lastMessage().content).toContain('qtap://Novel/ch1.md');
    });

    it('leaves a reference that names no store as it was given', async () => {
      await postLibrarianDeleteAnnouncement({ ...base, mountPoint: 'A Deleted Store' });
      expect(lastMessage().content).toContain('qtap://A%20Deleted%20Store/ch1.md');
    });
  });

  describe('hiddenFromCharacters suppression', () => {
    it('contentHiddenFromCharacters detects character_read:false (cascade-aware)', () => {
      expect(contentHiddenFromCharacters('---\ncharacter_read: false\n---\nbody')).toBe(true);
      expect(contentHiddenFromCharacters('---\ncharacter_read: "false"\n---\nbody')).toBe(true);
      expect(contentHiddenFromCharacters('---\nembed: false\n---\nbody')).toBe(false); // readable
      expect(contentHiddenFromCharacters('# no frontmatter')).toBe(false);
    });

    it('write announcement is suppressed when hiddenFromCharacters is true', async () => {
      const posted = await postLibrarianWriteAnnouncement({
        chatId: 'c-1',
        displayTitle: 'Secret.md',
        uri: 'qtap://self/Secret.md',
        scope: 'document_store',
        mountPoint: 'self',
        origin: byUser,
        change: { kind: 'created', body: '---\ncharacter_read: false\n---\nhidden' },
        hiddenFromCharacters: true,
      });
      expect(posted).toBeNull();
      expect(addMessage).not.toHaveBeenCalled();
    });

    it('delete / move announcements are suppressed when hiddenFromCharacters is true', async () => {
      const del = await postLibrarianDeleteAnnouncement({
        chatId: 'c-1',
        displayTitle: 'Secret.md',
        filePath: 'Secret.md',
        scope: 'document_store',
        mountPoint: 'self',
        origin: byUser,
        hiddenFromCharacters: true,
      });
      const mv = await postLibrarianMoveAnnouncement({
        chatId: 'c-1',
        oldDisplayTitle: 'Secret.md',
        newDisplayTitle: 'Secret2.md',
        oldUri: 'qtap://self/Secret.md',
        newUri: 'qtap://self/Secret2.md',
        scope: 'document_store',
        mountPoint: 'self',
        origin: byUser,
        isFolder: false,
        hiddenFromCharacters: true,
      });
      expect(del).toBeNull();
      expect(mv).toBeNull();
      expect(addMessage).not.toHaveBeenCalled();
    });

    it('still announces when hiddenFromCharacters is false (a readable doc)', async () => {
      await postLibrarianWriteAnnouncement({
        chatId: 'c-1',
        displayTitle: 'Open.md',
        uri: 'qtap://self/Open.md',
        scope: 'document_store',
        mountPoint: 'self',
        origin: byUser,
        change: { kind: 'created', body: 'visible' },
        hiddenFromCharacters: false,
      });
      expect(addMessage).toHaveBeenCalledTimes(1);
    });
  });
});
