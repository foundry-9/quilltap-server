/**
 * The disguise ledger and held mail survive a `.qtap` round-trip.
 *
 * - A chat's ledger exports as `disguise_timeline` records, assembles back into
 *   `data.disguiseTimeline`, and remaps onto the imported chat: fresh row ids,
 *   the seat checked against the seats the chat landed with, `knownTo` kept to
 *   those seats ("everyone" kept as it is), `hostMessageId` following the
 *   reminted message, the wearer and store following their maps.
 * - Held mail travels with the disguises it is addressed to: a document-stores
 *   export carrying `Disguises/Count Orlov.md` emits the letters held for that
 *   disguise as `held_mail` records (and none for a disguise it does not
 *   carry); the importer remaps a character sender and keeps a disguise one.
 *
 * Node environment (not jsdom): ReadableStream is a Node global but not a
 * jsdom one.
 */

import { createMockChat, createMockMessage } from '../fixtures/test-factories';

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}));

jest.mock('@/lib/logger', () => ({
  logger: {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn().mockReturnValue({
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    }),
  },
}));

jest.mock('@/lib/file-storage/manager', () => ({
  fileStorageManager: { downloadFile: jest.fn() },
}));

jest.mock('@/lib/plugins/registry', () => ({
  getPlugin: jest.fn(),
}));

jest.mock('@/lib/instance-settings', () => ({
  listPortableInstanceSettings: jest.fn(),
  // No store is Quilltap General here, so no theme drafts are left out.
  getGeneralMountPointId: jest.fn(async () => null),
}));

import { createNdjsonStream } from '@/lib/export/ndjson-writer';
import { assembleExportFromStream } from '@/lib/import/quilltap-import-stream';
import { getRepositories } from '@/lib/repositories/factory';
import { plainRepositoryMocks } from '../../../helpers/plain-repository-mocks';
import { everyRow } from '../../../helpers/every-row';
import { remapDisguiseTimelineRows } from '@/lib/import/quilltap-import/import-disguise-timeline';
import { remapHeldMailRows } from '@/lib/import/quilltap-import/import-held-mail';
import type { ChatDisguiseTimelineRow } from '@/lib/schemas/chat-disguise-timeline.types';
import type { HeldMailRow } from '@/lib/schemas/held-mail.types';

async function readAllText(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      total += value.byteLength;
    }
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder().decode(out);
}

function toRecords(text: string): AsyncIterable<unknown> {
  const records = text
    .split('\n')
    .filter((l) => l.length > 0)
    .map((l) => JSON.parse(l) as Record<string, unknown>);
  return (async function* () {
    for (const r of records) yield r;
  })();
}

const CHAT_ID = '33333333-3333-4333-8333-333333333333';
const NEW_CHAT_ID = '44444444-4444-4444-8444-444444444444';
const WEARER_ID = '11111111-1111-4111-8111-111111111111';
const NEW_WEARER_ID = '22222222-2222-4222-8222-222222222222';
const DISGUISE_ID = '66666666-6666-4666-8666-666666666666';
const OTHER_DISGUISE_ID = '67676767-6767-4767-8767-676767676767';
const SEAT_WEARER = 'seat-wearer';
const SEAT_CONFIDANT = 'seat-confidant';
const SEAT_GONE = 'seat-gone';
const HOST_MESSAGE = 'msg-host-old';
const HOST_MESSAGE_NEW = 'msg-host-new';
const STORE_ID = 'store-old';
const STORE_NEW = 'store-new';
const PORTRAIT_LINK = '88888888-8888-4888-8888-888888888880';
const PORTRAIT_LINK_NEW = '88888888-8888-4888-8888-888888888881';

const SNAPSHOT = {
  disguiseId: DISGUISE_ID,
  name: 'Count Orlov',
  aliases: [],
  pronouns: null,
  age: null,
  identity: 'A count of uncertain provenance.',
  description: null,
  physicalDescription: null,
  physicalPrompts: {},
  humanoid: true,
  wearerNotes: null,
  outfit: [],
  portraitImageId: PORTRAIT_LINK,
  source: { mountPointId: STORE_ID, path: 'Disguises/Count Orlov.md', bodySha256: 'c'.repeat(64) },
  takenAt: '2026-11-30T10:00:00.000Z',
};

function ledgerRow(over: Partial<ChatDisguiseTimelineRow> = {}): ChatDisguiseTimelineRow {
  return {
    id: '55555555-5555-4555-8555-555555555550',
    chatId: CHAT_ID,
    participantId: SEAT_WEARER,
    characterId: WEARER_ID,
    entryIndex: 0,
    effectiveAt: '2026-11-30T10:00:00.000Z',
    kind: 'on',
    disguiseId: DISGUISE_ID,
    disguiseName: 'Count Orlov',
    snapshot: SNAPSHOT,
    announcement: 'swap',
    knownTo: [SEAT_CONFIDANT, SEAT_GONE],
    outfitEntryBefore: 2,
    sourceMountPointId: STORE_ID,
    sourcePath: 'Disguises/Count Orlov.md',
    hostMessageId: HOST_MESSAGE,
    source: 'operator',
    createdAt: '2026-11-30T10:00:00.000Z',
    ...over,
  };
}

const LEDGER: ChatDisguiseTimelineRow[] = [
  ledgerRow(),
  ledgerRow({
    id: '55555555-5555-4555-8555-555555555551',
    entryIndex: 1,
    effectiveAt: '2026-11-30T11:00:00.000Z',
    kind: 'audience',
    announcement: 'reveal',
    knownTo: 'everyone',
    hostMessageId: null,
    createdAt: '2026-11-30T11:00:00.000Z',
  }),
  ledgerRow({
    id: '55555555-5555-4555-8555-555555555552',
    entryIndex: 2,
    effectiveAt: '2026-11-30T12:00:00.000Z',
    kind: 'off',
    disguiseId: null,
    disguiseName: null,
    snapshot: null,
    announcement: 'none',
    knownTo: 'everyone',
    sourceMountPointId: null,
    sourcePath: null,
    hostMessageId: 'msg-never-landed',
    createdAt: '2026-11-30T12:00:00.000Z',
  }),
];

function remapContext(over: Partial<Parameters<typeof remapDisguiseTimelineRows>[1]> = {}) {
  let n = 0;
  return {
    chatIds: new Map([[CHAT_ID, NEW_CHAT_ID]]),
    characterIds: new Map([[WEARER_ID, NEW_WEARER_ID]]),
    imageIds: new Map([[PORTRAIT_LINK, PORTRAIT_LINK_NEW]]),
    mountPointIds: new Map([[STORE_ID, STORE_NEW]]),
    localMountPointIds: new Set<string>(),
    landed: new Map([
      [NEW_CHAT_ID, { participantIds: new Set([SEAT_WEARER, SEAT_CONFIDANT]), messageIds: new Set([HOST_MESSAGE_NEW]) }],
    ]),
    remapMessageId: (sourceChatId: string, id: string) =>
      sourceChatId === CHAT_ID && id === HOST_MESSAGE ? HOST_MESSAGE_NEW : null,
    mintId: () => `new-${n++}`,
    ...over,
  };
}

describe('NDJSON export — disguise_timeline records', () => {
  function primeRepos(ledger: unknown[]) {
    const chat = {
      ...createMockChat({ id: CHAT_ID, title: 'The Masked Ball' }),
      participants: [],
      tags: [],
    };
    const userRepos = {
      chats: {
        findById: jest.fn(async (id: string) => (id === CHAT_ID ? chat : null)),
        findAll: jest.fn(async () => [chat]),
        readEveryEvent: jest.fn(async () => everyRow([createMockMessage({ role: 'USER', content: 'Who is that?' })])),
      },
      characters: { findById: jest.fn(async () => null), findAll: jest.fn(async () => []) },
      tags: { findById: jest.fn(async () => null), findAll: jest.fn(async () => []) },
      memories: { readEveryOfCharacter: jest.fn(async () => everyRow([])) },
    };
    const globalRepos = {
      memoryExtractionCursors: { findByChatId: jest.fn(async () => ({})) },
      chatSceneCloses: { readEveryOfChat: jest.fn(async () => everyRow()) },
      conversationAnnotations: { readEveryOfChat: jest.fn(async () => everyRow([])) },
      chatDocuments: { readEveryOfChat: jest.fn(async () => everyRow([])) },
      chatInforms: { readEveryOfChat: jest.fn(async () => everyRow([])) },
      wardrobeHistory: { findByChatId: jest.fn(async () => []) },
      avatarTimeline: { findByChatId: jest.fn(async () => []) },
      disguiseTimeline: { readEveryOfChat: jest.fn(async (id: string) => everyRow(id === CHAT_ID ? ledger : [])) },
    };
    (getRepositories as jest.Mock).mockReturnValue(plainRepositoryMocks(globalRepos, userRepos));
  }

  async function exportText() {
    return readAllText(
      createNdjsonStream({ type: 'chats', scope: 'selected', selectedIds: [CHAT_ID], includeMemories: false })
    );
  }

  beforeEach(() => jest.clearAllMocks());

  it('exports every row with its chat and assembles them back unchanged', async () => {
    primeRepos(LEDGER);
    const text = await exportText();
    const result = await assembleExportFromStream(toRecords(text));
    const data = result.data as { disguiseTimeline?: unknown[] };

    expect(result.manifest.counts.disguiseTimeline).toBe(3);
    expect(data.disguiseTimeline).toEqual(LEDGER);
    // After the messages: a row's hostMessageId names a message already seen.
    expect(text.indexOf('"chat_message"')).toBeLessThan(text.indexOf('"disguise_timeline"'));
  });

  it('remaps onto the imported chat: seat, confidants, Host post, wearer, store and portrait', async () => {
    primeRepos(LEDGER);
    const result = await assembleExportFromStream(toRecords(await exportText()));
    const { rows, droppedInvalid, droppedUnknownSeat, droppedKnownToSeats, clearedHostMessages } =
      remapDisguiseTimelineRows((result.data as { disguiseTimeline: unknown[] }).disguiseTimeline, remapContext());

    expect(droppedInvalid).toBe(0);
    expect(droppedUnknownSeat).toBe(0);
    expect(rows.map((r) => r.id)).toEqual(['new-0', 'new-1', 'new-2']);
    expect(rows.map((r) => r.entryIndex)).toEqual([0, 1, 2]);
    expect(rows.every((r) => r.chatId === NEW_CHAT_ID && r.characterId === NEW_WEARER_ID)).toBe(true);
    expect(rows.every((r) => r.participantId === SEAT_WEARER)).toBe(true);

    // A confidant who is not a seat in the landed chat is let go; "everyone" stays.
    expect(rows[0].knownTo).toEqual([SEAT_CONFIDANT]);
    expect(rows[1].knownTo).toBe('everyone');
    expect(rows[2].knownTo).toBe('everyone');
    expect(droppedKnownToSeats).toBe(1);

    // The Host post follows its reminted message; one that never landed clears.
    expect(rows[0].hostMessageId).toBe(HOST_MESSAGE_NEW);
    expect(rows[1].hostMessageId).toBeNull();
    expect(rows[2].hostMessageId).toBeNull();
    expect(clearedHostMessages).toBe(1);

    expect(rows[0].sourceMountPointId).toBe(STORE_NEW);
    expect(rows[0].snapshot?.portraitImageId).toBe(PORTRAIT_LINK_NEW);
    expect(rows[0].snapshot?.source?.mountPointId).toBe(STORE_NEW);
    expect(rows[0].snapshot?.disguiseId).toBe(DISGUISE_ID);
    expect(rows[0]).toMatchObject({
      effectiveAt: LEDGER[0].effectiveAt,
      kind: 'on',
      announcement: 'swap',
      outfitEntryBefore: 2,
      source: 'operator',
      createdAt: LEDGER[0].createdAt,
    });
    expect(rows[2].snapshot).toBeNull();
  });

  it('drops a row whose seat the chat does not have, and one whose chat was not imported', () => {
    const result = remapDisguiseTimelineRows(
      [ledgerRow({ participantId: SEAT_GONE }), ledgerRow({ chatId: '99999999-9999-4999-8999-999999999999' }), { nonsense: true }],
      remapContext(),
    );
    expect(result.rows).toHaveLength(0);
    expect(result.droppedUnknownSeat).toBe(1);
    expect(result.droppedUnknownChat).toBe(1);
    expect(result.droppedInvalid).toBe(1);
  });

  it('keeps a store already on this instance and clears one that is nowhere', () => {
    const { rows } = remapDisguiseTimelineRows(
      [ledgerRow({ sourceMountPointId: 'store-local' }), ledgerRow({ sourceMountPointId: 'store-nowhere' })],
      remapContext({ localMountPointIds: new Set(['store-local']) }),
    );
    expect(rows.map((r) => r.sourceMountPointId)).toEqual(['store-local', null]);
  });

  it('emits nothing for a chat with no ledger', async () => {
    primeRepos([]);
    expect(await exportText()).not.toContain('disguise_timeline');
  });
});

describe('NDJSON export — held_mail records', () => {
  const MOUNT = {
    id: 'mp-1',
    name: 'The Green Room',
    basePath: '',
    mountType: 'database' as const,
    storeType: 'documents' as const,
    includePatterns: ['**/*.md'],
    excludePatterns: [],
    enabled: true,
  };
  const DISGUISE_DOC = {
    mountPointId: 'mp-1',
    relativePath: 'Disguises/Count Orlov.md',
    fileName: 'Count Orlov.md',
    fileType: 'markdown',
    content: `---\nid: ${DISGUISE_ID}\nname: Count Orlov\ncreatedAt: '2026-11-01T00:00:00.000Z'\nupdatedAt: '2026-11-01T00:00:00.000Z'\n---\n\n## Identity\n\nA count of uncertain provenance.\n`,
    contentSha256: 'a'.repeat(64),
    plainTextLength: 30,
    lastModified: '2026-11-01T00:00:00.000Z',
    folderId: null,
    fileId: 'file-1',
    linkId: 'link-1',
    linkGroupId: null,
  };
  const LETTER_FROM_CHARACTER: HeldMailRow = {
    id: '77777777-7777-4777-8777-777777777770',
    disguiseId: DISGUISE_ID,
    disguiseName: 'Count Orlov',
    fromName: 'Vivienne',
    fromPostalId: WEARER_ID,
    sentAt: '2026-11-30T09:00:00.000Z',
    body: 'My dear Count, the ball is on Thursday.',
    inReplyTo: null,
    createdAt: '2026-11-30T09:00:00.000Z',
  };
  const LETTER_FROM_DISGUISE: HeldMailRow = {
    ...LETTER_FROM_CHARACTER,
    id: '77777777-7777-4777-8777-777777777771',
    fromName: 'The Duchess',
    fromPostalId: OTHER_DISGUISE_ID,
    inReplyTo: 'Mail/Inbox/2026-11-29 a letter.md',
  };
  const LETTER_ELSEWHERE: HeldMailRow = {
    ...LETTER_FROM_CHARACTER,
    id: '77777777-7777-4777-8777-777777777772',
    disguiseId: OTHER_DISGUISE_ID,
    disguiseName: 'The Duchess',
  };

  function primeRepos() {
        (getRepositories as jest.Mock).mockReturnValue({
      docMountPoints: { findById: jest.fn(async () => MOUNT), findAll: jest.fn(async () => [MOUNT]) },
      docMountFolders: { readEveryOfMountPoint: jest.fn(async () => everyRow([])) },
      docMountFileLinks: { findByIdsWithContentOrThrow: jest.fn(async () => []) },
      docMountDocuments: { findByMountPointId: jest.fn(async () => [DISGUISE_DOC]) },
      docMountBlobs: { listByMountPoint: jest.fn(async () => []) },
      docMountLinkMeta: {
        readEveryOfLinks: jest.fn(async () => everyRow()),
        findSubjectsByLinkIdsOrThrow: jest.fn(async () => new Map()),
      },
      projectDocMountLinks: { readEveryOfMountPoint: jest.fn(async () => everyRow([])) },
      heldMail: {
        readEveryOfDisguises: jest.fn(async (ids: string[]) =>
          everyRow([LETTER_FROM_CHARACTER, LETTER_FROM_DISGUISE, LETTER_ELSEWHERE].filter((letter) => ids.includes(letter.disguiseId)))),
      },
    });
  }

  beforeEach(() => jest.clearAllMocks());

  it('carries the letters held for the disguises the export carries, and only those', async () => {
    primeRepos();
    const text = await readAllText(
      createNdjsonStream({ type: 'document-stores', scope: 'selected', selectedIds: ['mp-1'] })
    );
    const result = await assembleExportFromStream(toRecords(text));
    const data = result.data as { heldMail?: HeldMailRow[] };

    expect(result.manifest.counts.heldMail).toBe(2);
    expect(data.heldMail).toEqual([LETTER_FROM_CHARACTER, LETTER_FROM_DISGUISE]);
  });

  it('remaps a character sender, keeps a disguise sender, and mints fresh ids', () => {
    let n = 0;
    const { rows, droppedInvalid } = remapHeldMailRows(
      [LETTER_FROM_CHARACTER, LETTER_FROM_DISGUISE, { nonsense: true }],
      { characterIds: new Map([[WEARER_ID, NEW_WEARER_ID]]), mintId: () => `letter-${n++}` },
    );
    expect(droppedInvalid).toBe(1);
    expect(rows.map((r) => r.id)).toEqual(['letter-0', 'letter-1']);
    expect(rows[0].fromPostalId).toBe(NEW_WEARER_ID);
    expect(rows[1].fromPostalId).toBe(OTHER_DISGUISE_ID);
    expect(rows.every((r) => r.disguiseId === DISGUISE_ID)).toBe(true);
    expect(rows[1].inReplyTo).toBe(LETTER_FROM_DISGUISE.inReplyTo);
  });
});
