/**
 * The unsent console upload sweep (#1055): a file attached in a console and
 * never sent is deleted once it is past the age limit, and nothing else is.
 */

jest.mock('@/lib/logger', () => {
  const child = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  return { logger: { ...child, child: () => child } };
});
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }));
jest.mock('@/lib/instance-settings', () => ({
  getConsoleUploads: jest.fn(),
  forgetConsoleUploads: jest.fn(),
  getGeneralMountPointId: jest.fn(),
}));
jest.mock('@/lib/console-engine/attachments', () => ({ discardConsoleAttachment: jest.fn() }));
jest.mock('@/lib/files/get-file-associations', () => ({ getFileAssociations: jest.fn() }));

import {
  UNSENT_CONSOLE_UPLOAD_MAX_AGE_MS,
  sweepUnsentConsoleUploads,
} from '@/lib/background-jobs/maintenance/sweep-unsent-console-uploads';
import { getRepositories } from '@/lib/repositories/factory';
import { forgetConsoleUploads, getConsoleUploads, getGeneralMountPointId } from '@/lib/instance-settings';
import { discardConsoleAttachment } from '@/lib/console-engine/attachments';
import { getFileAssociations } from '@/lib/files/get-file-associations';
import { strictRepositoryFailuresActive } from '@/lib/database/repositories/strict-failures';

const GENERAL = 'general-mp';
const NOW = Date.parse('2026-06-20T12:00:00.000Z');
const OLD = new Date(NOW - UNSENT_CONSOLE_UPLOAD_MAX_AGE_MS - 1).toISOString();

type Link = { id: string; mountPointId: string; relativePath: string; sha256: string };
let links: Map<string, Link>;
let ledger: Record<string, { folder: string; path: string; sha256: string; uploadedAt: string }>;
let named: Set<string>;
let subjects: Map<string, string[]>;
const findNamedAttachmentIds = jest.fn();
const findByIdsWithContentOrThrow = jest.fn();
const findSubjectsByLinkIdsOrThrow = jest.fn();

/** An upload as the composer left it, its file untouched. */
function upload(id: string, over: { folder?: string; uploadedAt?: string } = {}) {
  const folder = over.folder ?? 'Brahma';
  const path = `${folder}/${id}.png`;
  ledger[id] = { folder, path, sha256: `sha-${id}`, uploadedAt: over.uploadedAt ?? OLD };
  links.set(id, { id, mountPointId: GENERAL, relativePath: path, sha256: `sha-${id}` });
}

const deletedIds = () => jest.mocked(discardConsoleAttachment).mock.calls.map((call) => call[1]);
const forgotten = () => jest.mocked(forgetConsoleUploads).mock.calls.flatMap((call) => [...call[0]]);

beforeEach(() => {
  jest.clearAllMocks();
  links = new Map();
  ledger = {};
  named = new Set();
  subjects = new Map();
  jest.mocked(getConsoleUploads).mockImplementation(async () => ledger);
  jest.mocked(getGeneralMountPointId).mockResolvedValue(GENERAL);
  jest.mocked(discardConsoleAttachment).mockResolvedValue('deleted');
  jest.mocked(getFileAssociations).mockResolvedValue({ characters: [], messages: [] });
  findNamedAttachmentIds.mockImplementation(async () => named);
  findByIdsWithContentOrThrow.mockImplementation(async (ids: string[]) => ids.flatMap((id) => links.get(id) ?? []));
  findSubjectsByLinkIdsOrThrow.mockImplementation(async () => subjects);
  (getRepositories as jest.Mock).mockReturnValue({
    chats: { findNamedAttachmentIds },
    docMountFileLinks: { findByIdsWithContentOrThrow },
    docMountLinkMeta: { findSubjectsByLinkIdsOrThrow },
  });
});

describe('sweepUnsentConsoleUploads', () => {
  it('deletes an old upload nothing names, from its own console folder', async () => {
    upload('floor-plan');
    upload('swatch', { folder: 'Calliope' });

    await expect(sweepUnsentConsoleUploads(NOW)).resolves.toEqual({ due: 2, deleted: 2, kept: 0 });

    expect(discardConsoleAttachment).toHaveBeenCalledWith('Brahma', 'floor-plan', expect.anything());
    expect(discardConsoleAttachment).toHaveBeenCalledWith('Calliope', 'swatch', expect.anything());
    expect(forgotten()).toEqual(['floor-plan', 'swatch']);
  });

  it('leaves an upload newer than the limit alone, and on the ledger', async () => {
    upload('fresh', { uploadedAt: new Date(NOW - UNSENT_CONSOLE_UPLOAD_MAX_AGE_MS + 60_000).toISOString() });

    await expect(sweepUnsentConsoleUploads(NOW)).resolves.toEqual({ due: 0, deleted: 0, kept: 0 });

    expect(deletedIds()).toEqual([]);
    expect(forgotten()).toEqual([]);
    expect(findNamedAttachmentIds).not.toHaveBeenCalled();
  });

  it('never looks at a file with no mark: the person put it there', async () => {
    links.set('theirs', { id: 'theirs', mountPointId: GENERAL, relativePath: 'Brahma/theirs.png', sha256: 's' });

    await sweepUnsentConsoleUploads(NOW);

    expect(deletedIds()).toEqual([]);
  });

  it.each<[string, () => void]>([
    ['a message names it', () => { named.add('kept'); }],
    ['it was moved to another folder', () => { links.get('kept')!.relativePath = 'Keepers/kept.png'; }],
    ['it was moved to another store', () => { links.get('kept')!.mountPointId = 'elsewhere'; }],
    ['it was renamed in place', () => { links.get('kept')!.relativePath = 'Brahma/harbor map.png'; }],
    ['its content changed', () => { links.get('kept')!.sha256 = 'sha-edited'; }],
    ['it is filed for a chat or project', () => { subjects.set('kept', ['project-1']); }],
    ['it is a character portrait', () => {
      jest.mocked(getFileAssociations).mockResolvedValue({
        characters: [{ id: 'c1', name: 'Tobias Wren', usage: 'default' }],
        messages: [],
      });
    }],
    ['it is the profile picture', () => {
      jest.mocked(getFileAssociations).mockResolvedValue({ characters: [], messages: [], profile: true });
    }],
    ['it is already gone', () => { links.delete('kept'); }],
    ['its date cannot be read', () => { ledger.kept.uploadedAt = 'last Tuesday'; }],
  ])('deletes nothing and forgets the mark when %s', async (_why, arrange) => {
    upload('kept');
    arrange();

    const result = await sweepUnsentConsoleUploads(NOW);

    expect(result.deleted).toBe(0);
    expect(deletedIds()).toEqual([]);
    expect(forgotten()).toEqual(['kept']);
  });

  it('keeps an upload that was sent while the sweep was settling the ones before it', async () => {
    upload('floor-plan');
    upload('swatch');
    // The one read of the messages found neither. By the time the second is settled, a message carries it.
    jest.mocked(getFileAssociations).mockImplementation(async (id) => ({
      characters: [],
      messages: id === 'swatch' ? [{ chatId: 'chat-1', chatName: 'Curtains', messageId: 'message-1' }] : [],
    }));

    await expect(sweepUnsentConsoleUploads(NOW)).resolves.toEqual({ due: 2, deleted: 1, kept: 1 });

    expect(deletedIds()).toEqual(['floor-plan']);
    expect(forgotten()).toEqual(['floor-plan', 'swatch']);
  });

  it.each([
    ['messages', () => findNamedAttachmentIds.mockRejectedValue(new Error('no such table'))],
    ['stored files', () => findByIdsWithContentOrThrow.mockRejectedValue(new Error('index closed'))],
    ['General store id', () => jest.mocked(getGeneralMountPointId).mockResolvedValue(null)],
  ])('deletes and forgets nothing when the %s cannot be read', async (_what, arrange) => {
    upload('floor-plan');
    arrange();

    await expect(sweepUnsentConsoleUploads(NOW)).rejects.toThrow();

    expect(deletedIds()).toEqual([]);
    expect(forgotten()).toEqual([]);
  });

  it('asks about portraits with repository fallbacks off', async () => {
    upload('floor-plan');
    let strict = false;
    jest.mocked(getFileAssociations).mockImplementation(async () => {
      strict = strictRepositoryFailuresActive();
      return { characters: [], messages: [] };
    });

    await sweepUnsentConsoleUploads(NOW);

    expect(strict).toBe(true);
  });

  it('leaves an upload whose delete failed for the next pass, and goes on to the rest', async () => {
    upload('stuck');
    upload('floor-plan');
    jest.mocked(discardConsoleAttachment).mockRejectedValueOnce(new Error('disk on fire'));

    await expect(sweepUnsentConsoleUploads(NOW)).resolves.toEqual({ due: 2, deleted: 1, kept: 1 });

    expect(deletedIds()).toEqual(['stuck', 'floor-plan']);
    expect(forgotten()).toEqual(['floor-plan']);
  });

  it.each(['missing', 'kept-moved'] as const)(
    'leaves an upload on the ledger when its file was there and the delete answers "%s"',
    async (outcome) => {
      upload('stuck');
      upload('floor-plan');
      jest.mocked(discardConsoleAttachment).mockResolvedValueOnce(outcome);

      await expect(sweepUnsentConsoleUploads(NOW)).resolves.toEqual({ due: 2, deleted: 1, kept: 1 });

      expect(forgotten()).toEqual(['floor-plan']);
    },
  );

  it('deletes with repository fallbacks off, so a failed read or delete is not taken for a done one', async () => {
    upload('floor-plan');
    let strict = false;
    jest.mocked(discardConsoleAttachment).mockImplementation(async () => {
      strict = strictRepositoryFailuresActive();
      return 'deleted';
    });

    await sweepUnsentConsoleUploads(NOW);

    expect(strict).toBe(true);
  });
});
