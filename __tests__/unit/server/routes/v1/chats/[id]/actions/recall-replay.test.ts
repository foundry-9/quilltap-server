/**
 * Tests for the recall-replay developer action
 * (POST /api/v1/chats/[id]?action=recall-replay).
 *
 * The replay engine is mocked; this covers the route's
 * own work — tolerant body parsing, the sanitising of turnIndex/characterId/
 * limit, and the model it replays on.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  };
  logger.child = jest.fn(() => logger);
  return { logger };
});

jest.mock('@/lib/memory/recall/replay', () => ({
  runRecallReplay: jest.fn(),
}));

import { handleRecallReplay } from '@/server/routes/v1/chats/[id]/actions/recall-replay';
import { runRecallReplay } from '@/lib/memory/recall/replay';
import { defaultInstanceSettings, getInstanceSettings } from '@/lib/instance-settings';
import { useFakeRepositories } from '@/__tests__/helpers/fake-repositories';

jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('@/lib/instance-settings'),
  getInstanceSettings: jest.fn(),
}));

const runReplay = runRecallReplay as jest.MockedFunction<typeof runRecallReplay>;

const profile = (id: string, over: object = {}) => ({ id, provider: 'OPENAI', modelName: `${id}-model`, parameters: {}, ...over });
const PROFILE_A = profile('profile-a');
const PROFILE_B = profile('profile-b');

const REPLAY_RESULT = { turnIndex: 4, inert: [], live: [] } as never;

function makeCtx({ cheapLLMSettings = {}, profiles = [PROFILE_A, PROFILE_B] }: { cheapLLMSettings?: object; profiles?: object[] } = {}) {
  const defaults = defaultInstanceSettings();
  jest.mocked(getInstanceSettings).mockResolvedValue({ ...defaults, cheapLLMSettings: { ...defaults.cheapLLMSettings, ...cheapLLMSettings } } as never);
  const repos = useFakeRepositories({
    connections: { findAll: async () => profiles as never, findAllOrThrow: async () => profiles as never },
  });
  return { user: { id: 'user-1' }, repos: repos.container } as never;
}

function chat(participants: object[] = [], over: object = {}) {
  return { id: 'chat-1', participants: participants.map((p) => ({ type: 'CHARACTER', controlledBy: 'llm', status: 'active', ...p })), ...over } as never;
}

/** The connection profile the replay's model call is asked of. */
const askedOf = () => runReplay.mock.calls[0][0].cheapLLM.connectionProfileId;

/** The route reads the body with `req.text()` so an empty body is legal. */
function req(raw: string) {
  return { text: async () => raw } as never;
}

function jsonReq(body: unknown) {
  return req(JSON.stringify(body));
}

beforeEach(() => {
  jest.clearAllMocks();
  runReplay.mockResolvedValue(REPLAY_RESULT);
});

describe('handleRecallReplay', () => {
  it('runs the replay and returns its result', async () => {
    const res = await handleRecallReplay(jsonReq({}), 'chat-1', chat(), makeCtx());

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual(REPLAY_RESULT);
  });

  it('accepts an entirely empty body', async () => {
    const res = await handleRecallReplay(req('   '), 'chat-1', chat(), makeCtx());

    expect(res.status).toBe(200);
    expect(runReplay).toHaveBeenCalledWith(
      expect.objectContaining({ chatId: 'chat-1', userId: 'user-1' })
    );
  });

  it('400s on a body that is not JSON', async () => {
    const res = await handleRecallReplay(req('{not json'), 'chat-1', chat(), makeCtx());

    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: 'Body must be JSON' });
    expect(runReplay).not.toHaveBeenCalled();
  });

  describe('parameter sanitising', () => {
    it('passes through a valid turnIndex, characterId, and limit', async () => {
      await handleRecallReplay(
        jsonReq({ turnIndex: 4, characterId: 'char-a', limit: 25 }),
        'chat-1',
        chat(),
        makeCtx()
      );

      expect(runReplay).toHaveBeenCalledWith(
        expect.objectContaining({ turnIndex: 4, characterId: 'char-a', limit: 25 })
      );
    });

    it.each([
      ['zero', 0],
      ['negative', -3],
      ['fractional', 2.5],
      ['a string', '4'],
    ])('drops a turnIndex that is %s', async (_label, turnIndex) => {
      await handleRecallReplay(jsonReq({ turnIndex }), 'chat-1', chat(), makeCtx());

      expect(runReplay.mock.calls[0][0].turnIndex).toBeUndefined();
    });

    it.each([
      ['zero', 0],
      ['fractional', 10.5],
      ['a string', '25'],
    ])('drops a limit that is %s', async (_label, limit) => {
      await handleRecallReplay(jsonReq({ limit }), 'chat-1', chat(), makeCtx());

      expect(runReplay.mock.calls[0][0].limit).toBeUndefined();
    });

    it('clamps an oversized limit to 100', async () => {
      await handleRecallReplay(jsonReq({ limit: 5000 }), 'chat-1', chat(), makeCtx());

      expect(runReplay.mock.calls[0][0].limit).toBe(100);
    });

    it('drops a non-string characterId', async () => {
      await handleRecallReplay(jsonReq({ characterId: 42 }), 'chat-1', chat(), makeCtx());

      expect(runReplay.mock.calls[0][0].characterId).toBeUndefined();
    });
  });

  describe('the model it replays on', () => {
    it.each([
      ["the first seat's that has one", [{ connectionProfileId: null }, { connectionProfileId: 'profile-b' }], 'profile-b'],
      ["the next seat's when a profile is gone", [{ connectionProfileId: 'profile-deleted' }, { connectionProfileId: 'profile-b' }], 'profile-b'],
      ['the first profile when no seat has one and none is the default', [{}], 'profile-a'],
    ])('is %s', async (_what, seats, expected) => {
      await handleRecallReplay(jsonReq({}), 'chat-1', chat(seats), makeCtx());
      expect(askedOf()).toBe(expected);
    });

    it('is the one the Cheap LLM settings name', async () => {
      await handleRecallReplay(
        jsonReq({}), 'chat-1', chat([{ connectionProfileId: 'profile-a' }]), makeCtx({ cheapLLMSettings: { defaultCheapProfileId: 'profile-b' } })
      );
      expect(askedOf()).toBe('profile-b');
    });

    it('is the uncensored desk for an Unmoderated chat, as in the turn it replays', async () => {
      const profiles = [PROFILE_A, profile('desk', { isDangerousCompatible: true })];
      await handleRecallReplay(
        jsonReq({}), 'chat-1', chat([{ connectionProfileId: 'profile-a' }], { conciergeMode: 'unmoderated' }), makeCtx({ profiles })
      );
      expect(askedOf()).toBe('desk');
    });
  });

  describe('preconditions', () => {
    it('runs on the default settings when none have been saved', async () => {
      const res = await handleRecallReplay(
        jsonReq({}),
        'chat-1',
        chat(),
        makeCtx()
      );

      expect(res.status).toBe(200);
      await expect(res.json()).resolves.toEqual(REPLAY_RESULT);
      expect(runReplay).toHaveBeenCalledTimes(1);
    });

    it('400s when no connection profiles are configured', async () => {
      const res = await handleRecallReplay(jsonReq({}), 'chat-1', chat(), makeCtx({ profiles: [] }));

      expect(res.status).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: 'No connection profiles available' });
      expect(runReplay).not.toHaveBeenCalled();
    });
  });

  it('surfaces a replay failure as a 400 carrying the underlying message', async () => {
    runReplay.mockRejectedValue(new Error('turn 99 is past the end of the chat'));

    const res = await handleRecallReplay(jsonReq({ turnIndex: 99 }), 'chat-1', chat(), makeCtx());

    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({
      error: 'turn 99 is past the end of the chat',
    });
  });

  it('reports a thrown string as its own message', async () => {
    runReplay.mockRejectedValue('kaboom');

    const res = await handleRecallReplay(jsonReq({}), 'chat-1', chat(), makeCtx());

    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: 'kaboom' });
  });

  it('uses a generic message when the replay rejects with no message', async () => {
    runReplay.mockRejectedValue(undefined);

    const res = await handleRecallReplay(jsonReq({}), 'chat-1', chat(), makeCtx());

    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: 'Recall replay failed' });
  });
});

describe('handleRecallReplay — harness knobs (R7)', () => {
  it('passes a valid tuning, saved signals and asOf through to the replay', async () => {
    const tuning = { boostGateAbs: 0.45, boostGateMargin: 0.15, boostGateRamp: 0.1, boostCap: 1.6 };
    const signals = { keywords: ['fair'], paraphrase: 'the fair', retrospective: true, entities: ['Wheel'] };

    const res = await handleRecallReplay(jsonReq({ tuning, signals, asOf: true }), 'chat-1', chat(), makeCtx());

    expect(res.status).toBe(200);
    expect(runReplay).toHaveBeenCalledWith(expect.objectContaining({ tuning, signals, asOf: true }));
  });

  it('400s on an unknown tuning key, naming it', async () => {
    const res = await handleRecallReplay(jsonReq({ tuning: { boostGateMarginX: 0.1 } }), 'chat-1', chat(), makeCtx());

    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toContain('boostGateMarginX');
    expect(runReplay).not.toHaveBeenCalled();
  });

  it('400s on malformed signals', async () => {
    const res = await handleRecallReplay(jsonReq({ signals: { keywords: 'fair' } }), 'chat-1', chat(), makeCtx());

    expect(res.status).toBe(400);
    expect(runReplay).not.toHaveBeenCalled();
  });

  it('400s on a non-boolean asOf', async () => {
    const res = await handleRecallReplay(jsonReq({ asOf: 'yes' }), 'chat-1', chat(), makeCtx());

    expect(res.status).toBe(400);
    expect(runReplay).not.toHaveBeenCalled();
  });

  it('defaults asOf to false and sends no tuning or signals', async () => {
    await handleRecallReplay(jsonReq({}), 'chat-1', chat(), makeCtx());

    expect(runReplay).toHaveBeenCalledWith(
      expect.objectContaining({ tuning: undefined, signals: undefined, asOf: false }),
    );
  });
});
