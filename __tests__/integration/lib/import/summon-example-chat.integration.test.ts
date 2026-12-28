/**
 * Summon From Lore's example chat reaches the instance: the bundle the wizard
 * assembles, imported as **Import Character** imports it, leaves a chat whose
 * one seat is the character just made (#914). A real instance.
 */

// --- Mocks (hoisted). The block a real-instance suite copies; see
// __tests__/helpers/real-instance.ts.
jest.mock('better-sqlite3', () => ({
  __esModule: true,
  default: require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')),
}));
jest.unmock('@/lib/database/manager');
jest.unmock('@/lib/repositories/factory');
jest.unmock('@/lib/file-storage/character-vault-bridge');
jest.unmock('@/lib/plugins/provider-validation');
jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, unknown> => ({
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  });
  return { logger: makeLogger() };
});
jest.mock('@/lib/database/backends/sqlite/protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/protection'),
  startPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/llm-logs-protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/llm-logs-protection'),
  startLLMLogsPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/mount-index-protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/mount-index-protection'),
  startMountIndexPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/instance-lock', () => ({
  acquireInstanceLock: jest.fn(),
  releaseActiveInstanceLock: jest.fn(),
  releaseInstanceLock: jest.fn(),
  startLockHeartbeat: jest.fn(),
  stopLockHeartbeat: jest.fn(),
  registerInstanceLockShutdownHandler: jest.fn(),
  InstanceLockError: class InstanceLockError extends Error {},
}));
// A chat that is imported or restored is queued for search: no real job child runs it.
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { assembleQtapExport } from '@/lib/services/ai-import.service';
import { historyCutFor } from '@/lib/chat/context/message-attribution';
import { executeImport } from '@/lib/import/quilltap-import-service';
import { validateQtapExport } from '@/lib/validation/qtap-schema-validator';

let instance: RealInstance;
beforeAll(async () => { instance = await startRealInstance('summon-example-chat'); }, 240_000);
afterAll(async () => { await instance?.stop(); });

it('imports the example chat, seated with the new character', async () => {
  const bundle = assembleQtapExport(
    {
      character_basics: { name: 'Philippa Thistlewood' },
      chats: {
        title: 'Tea on the Observatory Roof',
        messages: [
          { role: 'ASSISTANT', content: '*pours* Mind the telescope.' },
          { role: 'USER', content: 'Is that Saturn?' },
          { role: 'ASSISTANT', content: 'That is a lamp.' },
        ],
      },
    },
    false,
    true,
    '5.0.1',
  );
  expect(validateQtapExport(bundle)).toEqual({ valid: true, errors: [] });

  // As it travels: through the browser, as JSON.
  const result = await executeImport(SINGLE_USER_ID, JSON.parse(JSON.stringify(bundle)), {
    conflictStrategy: 'duplicate', includeMemories: true, includeRelatedEntities: true,
  } as any);

  expect(result.warnings).toEqual([]);
  expect(result.imported).toMatchObject({ characters: 1, chats: 1, messages: 3 });
  const character = (await getRepositories().characters.findAll()).find((one) => one.name === 'Philippa Thistlewood')!;
  const [chat, ...others] = await getRepositories().chats.findAll();
  expect(others).toEqual([]);
  expect(chat.title).toBe('Tea on the Observatory Roof');
  expect(chat.participants).toHaveLength(1);
  const [seat] = chat.participants;
  expect(seat).toMatchObject({ characterId: character.id, controlledBy: 'llm', status: 'active' });
  expect(seat.id).not.toBe(character.id);

  const lines = await getRepositories().chats.getMessages(chat.id);
  expect(lines.map((line) => (line.type === 'message' ? [line.role, line.content, line.participantId ?? null] : null))).toEqual([
    ['ASSISTANT', '*pours* Mind the telescope.', seat.id],
    ['USER', 'Is that Saturn?', null],
    ['ASSISTANT', 'That is a lamp.', seat.id],
  ]);
  for (const line of lines) expect(Date.parse(line.createdAt)).toBeLessThanOrEqual(Date.now());
  // It was there from the first line, so it can still read it when a second seat is added.
  expect(historyCutFor(seat, lines)).toBe(lines[0].createdAt);
}, 240_000);
