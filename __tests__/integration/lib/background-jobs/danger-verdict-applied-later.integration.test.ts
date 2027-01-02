/**
 * A chat judged dangerous whose move to Unmoderated failed is moved by the next
 * scan (S4.P6, L077). The verdict was stored and is never asked for again, so
 * such a chat stayed Moderated for good.
 *
 * Real SQLite, the real scan, handler and flip. A trigger makes the one
 * statement fail as a statement does, so the repository's own handling of it is
 * what the test sees.
 */

jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('@/lib/instance-settings'),
  getInstanceSettings: jest.fn(),
}));
jest.mock('@/lib/plugins/ensure-loaded', () => ({ ensurePluginsLoaded: jest.fn() }));
jest.mock('@/lib/plugins/moderation-provider-registry', () => ({
  moderationProviderRegistry: { isInitialized: () => true, getAllProviders: () => [] },
}));

import '../../../helpers/real-instance-mocks';

import { startRealInstance, type RealInstance } from '@/__tests__/helpers/real-instance';
import { claimRules } from '@/lib/background-jobs/claim-rules';
import { handleChatDangerClassification } from '@/lib/background-jobs/handlers/chat-danger-classification';
import { runScheduledDangerScan } from '@/lib/background-jobs/scheduled-danger-scan';
import { withAsyncTransaction } from '@/lib/database/async-transaction';
import { outsideConnectionTurn as outsideTurn } from '@/lib/database/connection-turn';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { defaultInstanceSettings, getInstanceSettings } from '@/lib/instance-settings';
import { createLLMProvider } from '@/lib/llm';
import { getRepositories } from '@/lib/repositories/factory';
import { applyConciergeFlip } from '@/lib/services/dangerous-content/manual-flip';

let instance: RealInstance;
let chatId: string;
const db = () => getRawDatabase()!;
const chats = () => getRepositories().chats;
const sendMessage = jest.fn();

beforeAll(async () => {
  instance = await startRealInstance('qt-danger-verdict-later', { template: true });
  const connections = getRepositories().connections;
  const key = await connections.createApiKey({ provider: 'OPENAI', label: 'Test', key_value: 'sk-test', isActive: true } as never);
  await connections.create({
    name: 'Cheap', provider: 'OPENAI', modelName: 'gpt-4o-mini', apiKeyId: key.id, isDefault: true, isCheap: true, parameters: {}, tags: [],
  } as never);
}, 240_000);
afterAll(async () => { await instance?.stop(); });

beforeEach(async () => {
  sendMessage.mockReset().mockResolvedValue({
    content: '{"isDangerous": true, "score": 0.9, "categories": [{"category": "violence", "score": 0.9}]}', finishReason: 'stop',
  });
  jest.mocked(createLLMProvider).mockResolvedValue({ sendMessage } as never);
  const settings = defaultInstanceSettings();
  jest.mocked(getInstanceSettings).mockResolvedValue({
    ...settings,
    conciergeSettings: {
      ...settings.conciergeSettings, enabled: true,
      preScreen: { ...settings.conciergeSettings.preScreen, summaryClassification: true },
    },
  } as never);
  db().exec('DELETE FROM background_jobs; DELETE FROM chats;');
  chatId = (await chats().create({
    title: 'The lighthouse', participants: [], tags: [], contextSummary: null, scenarioText: `A duel at dawn. ${Math.random()}`, messageCount: 1,
  } as never)).id;
});

/** Make the statements that `when` picks fail, until the answer is called. */
function failUpdates(when: string): () => void {
  db().exec(`CREATE TRIGGER refuse_it BEFORE UPDATE ON chats WHEN ${when} BEGIN SELECT RAISE(ABORT, 'disk I/O error'); END`);
  return () => { db().exec('DROP TRIGGER refuse_it'); };
}
const MOVES = "NEW.conciergeMode = 'unmoderated' AND OLD.conciergeMode IS NOT 'unmoderated'";

/** The scan queues the check, and the job runs. */
async function classify(): Promise<void> {
  await runScheduledDangerScan();
  const job = await getRepositories().backgroundJobs.claimNextJob(claimRules(['CHAT_DANGER_CLASSIFICATION'], [], () => undefined));
  await handleChatDangerClassification(job!);
  await getRepositories().backgroundJobs.markCompleted(job!.id, job!.attempts);
}

async function classifyWithoutTheMove(): Promise<void> {
  const mend = failUpdates(MOVES);
  try { await classify(); } finally { mend(); }
  expect(await chats().findById(chatId)).toMatchObject({ isDangerousChat: true, conciergeMode: 'moderated' });
}

const announcements = async () => (await chats().getMessages(chatId))
  .filter(m => m.type === 'message' && m.systemKind === 'danger');

it('moves the chat at the next scan, says so once, and does not ask the classifier again', async () => {
  await classifyWithoutTheMove();
  expect(await announcements()).toEqual([]);

  await runScheduledDangerScan();
  await runScheduledDangerScan();

  expect(await chats().findById(chatId)).toMatchObject({
    conciergeMode: 'unmoderated', conciergeModeSetBy: 'concierge', conciergeModeReason: 'classifier',
  });
  expect(await announcements()).toHaveLength(1);
  expect(sendMessage).toHaveBeenCalledTimes(1);
  expect(db().prepare('SELECT COUNT(*) FROM background_jobs').pluck().get()).toBe(1);
});

it('tries again at the scan after, when the move fails once more', async () => {
  await classifyWithoutTheMove();
  const mend = failUpdates(MOVES);
  try { await runScheduledDangerScan(); } finally { mend(); }
  expect((await chats().findById(chatId))?.conciergeMode).toBe('moderated');
  expect(await announcements()).toEqual([]);

  await runScheduledDangerScan();
  expect((await chats().findById(chatId))?.conciergeMode).toBe('unmoderated');
});

it("does not undo the operator's return to Moderated when the verdict could not be cleared", async () => {
  await classify();
  const moved = (await chats().findById(chatId))!;
  expect(moved.conciergeMode).toBe('unmoderated');

  const mend = failUpdates('OLD.isDangerousChat = 1 AND NEW.isDangerousChat = 0');
  try {
    await expect(applyConciergeFlip(chatId, 'moderated', moved)).rejects.toThrow('disk I/O error');
  } finally { mend(); }
  // The operator was told that it failed, and nothing was changed.
  expect((await chats().findById(chatId))?.conciergeMode).toBe('unmoderated');

  await applyConciergeFlip(chatId, 'moderated', moved);
  await runScheduledDangerScan();
  expect((await chats().findById(chatId))?.conciergeMode).toBe('moderated');
});

it("waits for another's open transaction, so that it is not undone with it", async () => {
  await classifyWithoutTheMove();
  let scan: Promise<unknown> | undefined;
  await expect(withAsyncTransaction('main', 'other work', async () => {
    scan = Promise.resolve().then(() => outsideTurn(runScheduledDangerScan));
    // Long enough for the scan to get as far as it can.
    for (let i = 0; i < 500; i++) await Promise.resolve();
    throw new Error('other work failed');
  })).rejects.toThrow('other work failed');
  await scan;

  expect((await chats().findById(chatId))?.conciergeMode).toBe('unmoderated');
  expect(await announcements()).toHaveLength(1);
});
