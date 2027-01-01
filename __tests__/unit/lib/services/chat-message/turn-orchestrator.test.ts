import {
  shouldChainNext,
  persistTurnParticipantId,
  executeTurnChain,
  DEFAULT_CHAIN_CONFIG,
} from '@/lib/services/chat-message/turn-orchestrator.service';
import * as turnManager from '@/lib/chat/turn-manager';
import { isCurrentTurnStopped } from '@/lib/chat/turn-control';

// Nobody here wears a disguise; the container this suite hands in is not the one the ledger is read from.
jest.mock('@/lib/disguises/ledger-loader', () => ({
  loadDisguiseLedger: async () => jest.requireActual<typeof import('@/lib/disguises/ledger')>('@/lib/disguises/ledger').EMPTY_DISGUISE_LEDGER,
}))
jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: jest.fn(() => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  })),
}));

jest.mock('@/lib/chat/turn-manager', () => ({
  calculateTurnStateFromHistory: jest.fn().mockReturnValue({
    lastSpeakerId: null,
    turnsSinceUser: 0,
    participantTurnCounts: new Map(),
  }),
  selectNextSpeaker: jest.fn().mockReturnValue({ nextSpeakerId: null, reason: 'no_speakers' }),
  // The room's character map is loaded once per selection; these tests drive
  // `selectNextSpeaker` directly, so it stands in as "no characters resolved".
  loadRoomCharacters: jest.fn().mockResolvedValue(new Map()),
  isAllLLMChat: jest.fn().mockReturnValue(false),
  loneCharacterHasAnswered: jest.requireActual('@/lib/chat/turn-manager/utils').loneCharacterHasAnswered,
  seatlessOperatorRoundAnswered: jest.requireActual('@/lib/chat/turn-manager/operator-round').seatlessOperatorRoundAnswered,
  parseTurnQueue: jest.requireActual('@/lib/chat/turn-manager/queue').parseTurnQueue,
  shouldPauseForAllLLM: jest.fn().mockReturnValue(false),
  isUserDrivenSeat: (p: { id?: string; controlledBy?: string } | null | undefined, ids?: readonly string[] | null) =>
    p?.controlledBy === 'user' || (Array.isArray(ids) && !!p?.id && ids.includes(p.id)),
  // The cycle rotation is resolved before every selection; these tests are about
  // the chain guards, so it stands in as "no rotation on file".
  resolveCycleOrder: jest.fn().mockResolvedValue([]),
}));

// The operator's hard stop is ambient (AsyncLocalStorage); these tests flip it by hand.
jest.mock('@/lib/chat/turn-control', () => ({
  isCurrentTurnStopped: jest.fn().mockReturnValue(false),
}));

jest.mock('@/lib/services/chat-message/streaming.service', () => ({
  encodeTurnStartEvent: jest.fn((_encoder: TextEncoder, data: unknown) => data),
  encodeTurnCompleteEvent: jest.fn((_encoder: TextEncoder, data: unknown) => data),
  encodeChainCompleteEvent: jest.fn((_encoder: TextEncoder, data: unknown) => data),
  safeEnqueue: jest.fn((controller: { enqueue: (chunk: unknown) => void }, chunk: unknown) => {
    controller.enqueue(chunk);
  }),
}));

jest.mock('@/lib/services/chat-message/memory-trigger.service', () => ({
  triggerTurnMemoryExtraction: jest.fn().mockResolvedValue(undefined),
}));

import { triggerTurnMemoryExtraction } from '@/lib/services/chat-message/memory-trigger.service';

const llmParticipant = {
  id: 'llm-1',
  characterId: 'char-llm-1',
  controlledBy: 'llm',
  type: 'CHARACTER',
  status: 'active',
  isActive: true,
};

const userParticipant = {
  id: 'user-p-1',
  characterId: 'char-user-1',
  controlledBy: 'user',
  type: 'CHARACTER',
  status: 'active',
  isActive: true,
};

describe('turn-orchestrator.service', () => {
  const createMockRepos = () => ({
    chats: {
      findById: jest.fn(),
      getMessages: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue(undefined),
    },
    characters: {
      findById: jest.fn().mockResolvedValue({ id: 'char-llm-1', name: 'TestChar' }),
    },
  });

  const createMockChat = (overrides: Record<string, unknown> = {}) => ({
    id: 'chat-1',
    isPaused: false,
    lastTurnParticipantId: null,
    turnQueue: '[]',
    participants: [llmParticipant],
    ...overrides,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    (turnManager.selectNextSpeaker as jest.Mock).mockReturnValue({ nextSpeakerId: null, reason: 'no_speakers' });
    // Mirrors the default `repos.characters` row above: the room map is where
    // the chain decision now reads its character name from.
    (turnManager.loadRoomCharacters as jest.Mock).mockResolvedValue(
      new Map([['char-llm-1', { id: 'char-llm-1', name: 'TestChar' }]]),
    );
    (turnManager.isAllLLMChat as jest.Mock).mockReturnValue(false);
  });

  describe('DEFAULT_CHAIN_CONFIG', () => {
    it('should have maxChainDepth of 20', () => {
      expect(DEFAULT_CHAIN_CONFIG.maxChainDepth).toBe(20);
    });

    it('should have maxChainTimeMs of 300000', () => {
      expect(DEFAULT_CHAIN_CONFIG.maxChainTimeMs).toBe(300000);
    });
  });

  describe('shouldChainNext', () => {
    it('returns chain: false when chat not found', async () => {
      const repos = createMockRepos();
      repos.chats.findById.mockResolvedValue(null);

      const result = await shouldChainNext(repos as any, 'chat-1', 'user-p', 0, Date.now());
      expect(result.chain).toBe(false);
      expect(result.reason).toBe('error');
    });

    it('returns chain: false when chat is paused', async () => {
      const repos = createMockRepos();
      repos.chats.findById.mockResolvedValue(createMockChat({ isPaused: true }));

      const result = await shouldChainNext(repos as any, 'chat-1', 'user-p', 0, Date.now());
      expect(result.chain).toBe(false);
      expect(result.reason).toBe('paused');
    });

    it('returns chain: false when maxChainDepth exceeded', async () => {
      const repos = createMockRepos();
      repos.chats.findById.mockResolvedValue(createMockChat());

      const config = { ...DEFAULT_CHAIN_CONFIG, maxChainDepth: 5 };
      const result = await shouldChainNext(repos as any, 'chat-1', 'user-p', 5, Date.now(), config);
      expect(result.chain).toBe(false);
      expect(result.reason).toBe('max_depth');
    });

    it('returns chain: false when maxChainTimeMs exceeded', async () => {
      const repos = createMockRepos();
      repos.chats.findById.mockResolvedValue(createMockChat());

      const startTime = Date.now() - 400000;
      const result = await shouldChainNext(repos as any, 'chat-1', 'user-p', 0, startTime);
      expect(result.chain).toBe(false);
      expect(result.reason).toBe('max_time');
    });

    it('returns chain: true when turn queue has LLM participant', async () => {
      const repos = createMockRepos();
      repos.chats.findById.mockResolvedValue(createMockChat({
        turnQueue: JSON.stringify(['llm-1']),
        participants: [llmParticipant, userParticipant],
      }));

      const result = await shouldChainNext(repos as any, 'chat-1', 'user-p-1', 0, Date.now());
      expect(result.chain).toBe(true);
      expect(result.participantId).toBe('llm-1');
      expect(result.characterName).toBe('TestChar');
    });

    it('returns chain: false when turn queue has user participant', async () => {
      const repos = createMockRepos();
      repos.chats.findById.mockResolvedValue(createMockChat({
        turnQueue: JSON.stringify(['user-p-1']),
        participants: [llmParticipant, userParticipant],
      }));

      const result = await shouldChainNext(repos as any, 'chat-1', 'user-p-1', 0, Date.now());
      expect(result.chain).toBe(false);
      expect(result.reason).toBe('user_turn');
    });

    it('passes over a queued character who has left the scene', async () => {
      const repos = createMockRepos();
      const absent = { ...llmParticipant, id: 'llm-2', status: 'absent', isActive: false };
      repos.chats.findById.mockResolvedValue(createMockChat({
        turnQueue: JSON.stringify(['llm-2', 'llm-1']),
        participants: [llmParticipant, absent],
      }));
      const result = await shouldChainNext(repos as any, 'chat-1', 'user-1', 0, Date.now(), DEFAULT_CHAIN_CONFIG);
      expect(result.participantId).toBe('llm-1');
    });

    it('uses selectNextSpeaker when queue is empty', async () => {
      const repos = createMockRepos();
      repos.chats.findById.mockResolvedValue(createMockChat({
        participants: [llmParticipant],
      }));
      (turnManager.selectNextSpeaker as jest.Mock).mockReturnValue({ nextSpeakerId: 'llm-1', reason: 'round_robin' });

      const result = await shouldChainNext(repos as any, 'chat-1', 'user-p', 0, Date.now());
      expect(turnManager.selectNextSpeaker).toHaveBeenCalled();
      expect(result.chain).toBe(true);
      expect(result.participantId).toBe('llm-1');
    });

    it('returns chain: false when selectNextSpeaker returns user', async () => {
      const repos = createMockRepos();
      repos.chats.findById.mockResolvedValue(createMockChat({
        participants: [llmParticipant, userParticipant],
      }));
      (turnManager.selectNextSpeaker as jest.Mock).mockReturnValue({ nextSpeakerId: 'user-p-1', reason: 'round_robin' });

      const result = await shouldChainNext(repos as any, 'chat-1', 'user-p-1', 0, Date.now());
      expect(result.chain).toBe(false);
      expect(result.reason).toBe('user_turn');
    });

    it('returns chain: false when no next speaker', async () => {
      const repos = createMockRepos();
      repos.chats.findById.mockResolvedValue(createMockChat());
      (turnManager.selectNextSpeaker as jest.Mock).mockReturnValue({ nextSpeakerId: null, reason: 'no_speakers' });

      const result = await shouldChainNext(repos as any, 'chat-1', 'user-p', 0, Date.now());
      expect(result.chain).toBe(false);
      expect(result.reason).toBe('no_next_speaker');
    });

    it('uses DEFAULT_CHAIN_CONFIG when no config provided', async () => {
      const repos = createMockRepos();
      repos.chats.findById.mockResolvedValue(createMockChat());

      // chainDepth under default max (20), time under default max (300s)
      const result = await shouldChainNext(repos as any, 'chat-1', 'user-p', 5, Date.now());
      // Should not fail on depth/time, will proceed to speaker selection
      expect(result.reason).not.toBe('max_depth');
      expect(result.reason).not.toBe('max_time');
    });

    it('chain decision includes characterName from the room character map', async () => {
      const repos = createMockRepos();
      repos.chats.findById.mockResolvedValue(createMockChat({
        turnQueue: JSON.stringify(['llm-1']),
      }));
      (turnManager.loadRoomCharacters as jest.Mock).mockResolvedValue(
        new Map([['char-llm-1', { id: 'char-llm-1', name: 'Alice' }]]),
      );

      const result = await shouldChainNext(repos as any, 'chat-1', 'user-p', 0, Date.now());
      expect(result.chain).toBe(true);
      expect(result.characterName).toBe('Alice');
      expect(result.reason).toBe('continue');
    });
  });

  describe('a seatless operator with two or more characters', () => {
    const margit = { id: 'llm-m', characterId: 'char-m', controlledBy: 'llm', type: 'CHARACTER', status: 'active' };
    const tobias = { id: 'llm-t', characterId: 'char-t', controlledBy: 'llm', type: 'CHARACTER', status: 'active' };
    const post = { type: 'message', role: 'USER', participantId: null, content: 'Margit steps aboard.' };
    const said = (participantId: string) => ({ type: 'message', role: 'ASSISTANT', participantId, content: '…' });

    beforeEach(() => {
      (turnManager.selectNextSpeaker as jest.Mock).mockReturnValue({ nextSpeakerId: 'llm-m', reason: 'weighted_selection' });
    });

    it('hands the floor back once every character has answered the post', async () => {
      const repos = createMockRepos();
      repos.chats.findById.mockResolvedValue(createMockChat({ participants: [margit, tobias] }));
      repos.chats.getMessages.mockResolvedValue([said('llm-t'), post, said('llm-m'), said('llm-t')]);

      const result = await shouldChainNext(repos as any, 'chat-1', null, 1, Date.now());
      expect(result).toEqual({ chain: false, reason: 'user_turn' });
    });

    it('counts a passed turn as an answer', async () => {
      const repos = createMockRepos();
      repos.chats.findById.mockResolvedValue(createMockChat({ participants: [margit, tobias] }));
      repos.chats.getMessages.mockResolvedValue([
        post,
        said('llm-m'),
        { type: 'message', role: 'ASSISTANT', systemSender: 'host', systemKind: 'turn-pass', hostEvent: { participantId: 'llm-t' } },
      ]);

      const result = await shouldChainNext(repos as any, 'chat-1', null, 1, Date.now());
      expect(result).toEqual({ chain: false, reason: 'user_turn' });
    });

    it('keeps going until everyone has answered, whatever was said before the post', async () => {
      const repos = createMockRepos();
      repos.chats.findById.mockResolvedValue(createMockChat({ participants: [margit, tobias] }));
      repos.chats.getMessages.mockResolvedValue([said('llm-m'), post, said('llm-t')]);

      const result = await shouldChainNext(repos as any, 'chat-1', null, 1, Date.now());
      expect(result.chain).toBe(true);
    });

    it('leaves a chat with a user seat to the rotation', async () => {
      const repos = createMockRepos();
      repos.chats.findById.mockResolvedValue(createMockChat({
        participants: [margit, tobias, { ...userParticipant, status: 'active' }],
      }));
      repos.chats.getMessages.mockResolvedValue([post, said('llm-m'), said('llm-t')]);

      const result = await shouldChainNext(repos as any, 'chat-1', 'user-p-1', 1, Date.now());
      expect(result.chain).toBe(true);
    });

    it('leaves an autonomous room running', async () => {
      const repos = createMockRepos();
      repos.chats.findById.mockResolvedValue(createMockChat({ participants: [margit, tobias] }));
      repos.chats.getMessages.mockResolvedValue([post, said('llm-m'), said('llm-t')]);

      const result = await shouldChainNext(repos as any, 'chat-1', null, 1, Date.now(), DEFAULT_CHAIN_CONFIG, {
        neverPauseForUser: true,
      });
      expect(result.chain).toBe(true);
    });
  });

  describe('a lone character (bug 249)', () => {
    const lastSpokeWas = (id: string | null) =>
      (turnManager.calculateTurnStateFromHistory as jest.Mock).mockReturnValueOnce({
        lastSpeakerId: id,
        turnsSinceUser: 0,
        participantTurnCounts: new Map(),
      });

    beforeEach(() => {
      (turnManager.selectNextSpeaker as jest.Mock).mockReturnValue({ nextSpeakerId: 'llm-1', reason: 'only_character' });
    });

    it('hands the floor back to the operator once the only character has answered', async () => {
      const repos = createMockRepos();
      repos.chats.findById.mockResolvedValue(createMockChat({ participants: [llmParticipant] }));
      (turnManager.isAllLLMChat as jest.Mock).mockReturnValue(true);
      lastSpokeWas('llm-1');

      // A persona-less operator chains as '__user__' — present, with no seat.
      const result = await shouldChainNext(repos as any, 'chat-1', '__user__', 0, Date.now());
      expect(result).toEqual({ chain: false, reason: 'user_turn' });
    });

    it('lets the only character speak when they did not speak last', async () => {
      const repos = createMockRepos();
      repos.chats.findById.mockResolvedValue(createMockChat({ participants: [llmParticipant] }));
      lastSpokeWas(null);

      const result = await shouldChainNext(repos as any, 'chat-1', '__user__', 0, Date.now());
      expect(result.chain).toBe(true);
      expect(result.participantId).toBe('llm-1');
    });

    it('keeps a genuinely all-LLM monologue going (no human present)', async () => {
      const repos = createMockRepos();
      repos.chats.findById.mockResolvedValue(createMockChat({ participants: [llmParticipant] }));
      (turnManager.isAllLLMChat as jest.Mock).mockReturnValue(true);
      lastSpokeWas('llm-1');

      const result = await shouldChainNext(repos as any, 'chat-1', null, 0, Date.now());
      expect(result.chain).toBe(true);
      expect(result.participantId).toBe('llm-1');
    });

    it('counts a regenerated reply as one turn towards the pause', async () => {
      const repos = createMockRepos();
      repos.chats.findById.mockResolvedValue(createMockChat({ participants: [llmParticipant] }));
      const version = (id: string, swipeIndex: number) =>
        ({ type: 'message', id, role: 'ASSISTANT', participantId: 'llm-1', content: id, swipeGroupId: 'g', swipeIndex });
      repos.chats.getMessages.mockResolvedValue([
        { type: 'message', id: 'first', role: 'ASSISTANT', participantId: 'llm-1', content: 'first' },
        version('a', 0), version('b', 1), version('c', 2),
      ]);
      (turnManager.isAllLLMChat as jest.Mock).mockReturnValue(true);

      await shouldChainNext(repos as any, 'chat-1', null, 0, Date.now());
      expect(turnManager.shouldPauseForAllLLM).toHaveBeenCalledWith(2);
    });

    it('keeps an autonomous room monologue going even with an operator interjection on file', async () => {
      const repos = createMockRepos();
      repos.chats.findById.mockResolvedValue(createMockChat({ participants: [llmParticipant] }));
      lastSpokeWas('llm-1');

      const result = await shouldChainNext(repos as any, 'chat-1', '__user__', 0, Date.now(), DEFAULT_CHAIN_CONFIG, {
        neverPauseForUser: true,
      });
      expect(result.chain).toBe(true);
    });

    it('still honours a queued (nudged) turn for the same character', async () => {
      const repos = createMockRepos();
      repos.chats.findById.mockResolvedValue(createMockChat({
        participants: [llmParticipant],
        turnQueue: JSON.stringify(['llm-1']),
      }));
      lastSpokeWas('someone-else');

      const result = await shouldChainNext(repos as any, 'chat-1', '__user__', 0, Date.now());
      expect(result.chain).toBe(true);
      expect(result.selectionReason).toBe('queue');
    });
  });

  describe('executeTurnChain', () => {
    const encoder = new TextEncoder();

    const initialResult = {
      isMultiCharacter: true,
      hasContent: true,
      messageId: 'msg-1',
      userParticipantId: 'user-p-1',
      isPaused: false,
    };

    it('processes chained turns and emits completion events', async () => {
      const repos = createMockRepos();
      const controller = { enqueue: jest.fn() } as any;
      const decideNextTurn = jest
        .fn()
        .mockResolvedValueOnce({ chain: true, participantId: 'llm-1', characterName: 'Alice', reason: 'continue' })
        .mockResolvedValueOnce({ chain: false, participantId: null, reason: 'cycle_complete' });
      const persistTurnParticipant = jest.fn().mockResolvedValue(undefined);
      const processChainedMessage = jest.fn().mockResolvedValue({
        ...initialResult,
        messageId: 'msg-2',
      });

      await executeTurnChain({
        repos: repos as any,
        chatId: 'chat-1',
        userId: 'user-1',
        initialResult,
        initialContinueMode: false,
        controller,
        encoder,
        processChainedMessage,
        decideNextTurn,
        persistTurnParticipant,
      });

      expect(processChainedMessage).toHaveBeenCalledWith({
        continueMode: true,
        respondingParticipantId: 'llm-1',
      });
      expect(persistTurnParticipant).toHaveBeenCalledWith(repos, 'chat-1', null);
      expect(controller.enqueue).toHaveBeenCalledWith(expect.objectContaining({
        participantId: 'llm-1',
        chainDepth: 1,
      }));
    });

    it('continues the chain when a chained turn is skipped (nothing to add)', async () => {
      const repos = createMockRepos();
      const controller = { enqueue: jest.fn() } as any;
      const decideNextTurn = jest
        .fn()
        .mockResolvedValueOnce({ chain: true, participantId: 'llm-1', characterName: 'Alice', reason: 'continue' })
        .mockResolvedValueOnce({ chain: true, participantId: 'llm-2', characterName: 'Bob', reason: 'continue' })
        .mockResolvedValueOnce({ chain: false, participantId: null, reason: 'cycle_complete' });
      const persistTurnParticipant = jest.fn().mockResolvedValue(undefined);
      // First chained turn is a skip; second has content. The skip must NOT stop
      // the chain — decideNextTurn should be consulted a second time.
      const processChainedMessage = jest
        .fn()
        .mockResolvedValueOnce({ ...initialResult, hasContent: false, skipped: true, skippedParticipantId: 'llm-1', messageId: null })
        .mockResolvedValueOnce({ ...initialResult, messageId: 'msg-2' });

      await executeTurnChain({
        repos: repos as any,
        chatId: 'chat-1',
        userId: 'user-1',
        initialResult,
        initialContinueMode: false,
        controller,
        encoder,
        processChainedMessage,
        decideNextTurn,
        persistTurnParticipant,
      });

      expect(processChainedMessage).toHaveBeenCalledTimes(2);
      // The turnComplete event for the skipped turn carries skipped:true.
      expect(controller.enqueue).toHaveBeenCalledWith(expect.objectContaining({
        participantId: 'llm-1',
        skipped: true,
      }));
    });

    it('continues the chain when the INITIAL turn is skipped', async () => {
      const repos = createMockRepos();
      const controller = { enqueue: jest.fn() } as any;
      const decideNextTurn = jest
        .fn()
        .mockResolvedValueOnce({ chain: true, participantId: 'llm-1', characterName: 'Alice', reason: 'continue' })
        .mockResolvedValueOnce({ chain: false, participantId: null, reason: 'cycle_complete' });
      const persistTurnParticipant = jest.fn().mockResolvedValue(undefined);
      const processChainedMessage = jest.fn().mockResolvedValue({ ...initialResult, messageId: 'msg-2' });

      // Initial turn skipped (no content) but skipped:true — the entry gate must
      // NOT short-circuit; the chain proceeds to the next speaker.
      await executeTurnChain({
        repos: repos as any,
        chatId: 'chat-1',
        userId: 'user-1',
        initialResult: { ...initialResult, hasContent: false, skipped: true, skippedParticipantId: 'llm-0', messageId: null },
        initialContinueMode: false,
        controller,
        encoder,
        processChainedMessage,
        decideNextTurn,
        persistTurnParticipant,
      });

      expect(processChainedMessage).toHaveBeenCalledTimes(1);
    });

    it('ends the chain, unpaused, when a chained turn yields to the raised hand', async () => {
      const repos = createMockRepos();
      const controller = { enqueue: jest.fn() } as any;
      const decideNextTurn = jest
        .fn()
        .mockResolvedValueOnce({ chain: true, participantId: 'llm-1', characterName: 'Alice', reason: 'continue' })
        .mockResolvedValueOnce({ chain: true, participantId: 'llm-2', characterName: 'Bob', reason: 'continue' });
      const persistTurnParticipant = jest.fn().mockResolvedValue(undefined);
      // A bare yield: no content, no skip — only `yielded` keeps it from reading
      // as an empty turn, and it must stop the chain rather than advance it.
      const processChainedMessage = jest
        .fn()
        .mockResolvedValueOnce({ ...initialResult, hasContent: false, messageId: null, yielded: true });

      await executeTurnChain({
        repos: repos as any,
        chatId: 'chat-1',
        userId: 'user-1',
        initialResult,
        initialContinueMode: false,
        controller,
        encoder,
        processChainedMessage,
        decideNextTurn,
        persistTurnParticipant,
      });

      expect(processChainedMessage).toHaveBeenCalledTimes(1);
      expect(decideNextTurn).toHaveBeenCalledTimes(1);
      expect(persistTurnParticipant).toHaveBeenCalledWith(repos, 'chat-1', null);
      expect(repos.chats.update).not.toHaveBeenCalledWith('chat-1', { isPaused: true });
      expect(controller.enqueue).toHaveBeenCalledWith(expect.objectContaining({
        reason: 'yielded',
        nextSpeakerId: null,
        chainDepth: 1,
        paused: false,
      }));
    });

    it('ends the chain as a pause when the operator stops a chained turn', async () => {
      const repos = createMockRepos();
      const controller = { enqueue: jest.fn() } as any;
      const decideNextTurn = jest
        .fn()
        .mockResolvedValueOnce({ chain: true, participantId: 'llm-1', characterName: 'Alice', reason: 'continue' })
        .mockResolvedValueOnce({ chain: true, participantId: 'llm-2', characterName: 'Bob', reason: 'continue' });
      const persistTurnParticipant = jest.fn().mockResolvedValue(undefined);
      // The stopped turn kept its partial reply, so it has content — only the
      // stop flag keeps the chain from asking for the next speaker.
      const processChainedMessage = jest.fn().mockImplementation(async () => {
        (isCurrentTurnStopped as jest.Mock).mockReturnValue(true);
        return { ...initialResult, messageId: 'msg-partial' };
      });

      try {
        await executeTurnChain({
          repos: repos as any,
          chatId: 'chat-1',
          userId: 'user-1',
          initialResult,
          initialContinueMode: false,
          controller,
          encoder,
          processChainedMessage,
          decideNextTurn,
          persistTurnParticipant,
        });
      } finally {
        (isCurrentTurnStopped as jest.Mock).mockReturnValue(false);
      }

      expect(processChainedMessage).toHaveBeenCalledTimes(1);
      expect(decideNextTurn).toHaveBeenCalledTimes(1);
      expect(controller.enqueue).toHaveBeenCalledWith(expect.objectContaining({
        reason: 'stopped',
        chainDepth: 1,
        paused: true,
      }));
    });

    it('does not chain at all when the INITIAL turn was stopped', async () => {
      const repos = createMockRepos();
      const controller = { enqueue: jest.fn() } as any;
      const decideNextTurn = jest.fn();
      const persistTurnParticipant = jest.fn().mockResolvedValue(undefined);
      const processChainedMessage = jest.fn();
      (isCurrentTurnStopped as jest.Mock).mockReturnValue(true);

      try {
        await executeTurnChain({
          repos: repos as any,
          chatId: 'chat-1',
          userId: 'user-1',
          initialResult: { ...initialResult, hasContent: false, messageId: null },
          initialContinueMode: false,
          controller,
          encoder,
          processChainedMessage,
          decideNextTurn,
          persistTurnParticipant,
        });
      } finally {
        (isCurrentTurnStopped as jest.Mock).mockReturnValue(false);
      }

      expect(decideNextTurn).not.toHaveBeenCalled();
      expect(controller.enqueue).toHaveBeenCalledWith(expect.objectContaining({
        reason: 'stopped',
        chainDepth: 0,
        paused: true,
      }));
    });

    it('ends a yielded INITIAL turn without chaining', async () => {
      const repos = createMockRepos();
      const controller = { enqueue: jest.fn() } as any;
      const decideNextTurn = jest.fn();
      const persistTurnParticipant = jest.fn().mockResolvedValue(undefined);
      const processChainedMessage = jest.fn();

      await executeTurnChain({
        repos: repos as any,
        chatId: 'chat-1',
        userId: 'user-1',
        initialResult: { ...initialResult, yielded: true },
        initialContinueMode: true,
        controller,
        encoder,
        processChainedMessage,
        decideNextTurn,
        persistTurnParticipant,
      });

      expect(decideNextTurn).not.toHaveBeenCalled();
      expect(processChainedMessage).not.toHaveBeenCalled();
      expect(controller.enqueue).toHaveBeenCalledWith(expect.objectContaining({
        reason: 'yielded',
        chainDepth: 0,
        paused: false,
      }));
    });

    it('stops the chain on a genuinely empty turn (no content, no skip)', async () => {
      const repos = createMockRepos();
      const controller = { enqueue: jest.fn() } as any;
      const decideNextTurn = jest
        .fn()
        .mockResolvedValueOnce({ chain: true, participantId: 'llm-1', characterName: 'Alice', reason: 'continue' })
        .mockResolvedValueOnce({ chain: true, participantId: 'llm-2', characterName: 'Bob', reason: 'continue' });
      const persistTurnParticipant = jest.fn().mockResolvedValue(undefined);
      const processChainedMessage = jest.fn().mockResolvedValue({
        ...initialResult,
        hasContent: false,
        messageId: null,
      });

      await executeTurnChain({
        repos: repos as any,
        chatId: 'chat-1',
        userId: 'user-1',
        initialResult,
        initialContinueMode: false,
        controller,
        encoder,
        processChainedMessage,
        decideNextTurn,
        persistTurnParticipant,
      });

      // Empty (not skipped) stops after the first chained turn.
      expect(processChainedMessage).toHaveBeenCalledTimes(1);
    });

    it('stops immediately when chaining should not continue', async () => {
      const repos = createMockRepos();
      const controller = { enqueue: jest.fn() } as any;
      const decideNextTurn = jest.fn().mockResolvedValue({
        chain: false,
        participantId: null,
        reason: 'user_turn',
      });
      const persistTurnParticipant = jest.fn().mockResolvedValue(undefined);
      const processChainedMessage = jest.fn();

      await executeTurnChain({
        repos: repos as any,
        chatId: 'chat-1',
        userId: 'user-1',
        initialResult,
        initialContinueMode: false,
        controller,
        encoder,
        processChainedMessage,
        decideNextTurn,
        persistTurnParticipant,
      });

      expect(processChainedMessage).not.toHaveBeenCalled();
      expect(persistTurnParticipant).toHaveBeenCalledWith(repos, 'chat-1', null);
      expect(controller.enqueue).toHaveBeenCalledWith(expect.objectContaining({
        reason: 'user_turn',
        nextSpeakerId: null,
      }));
    });

    it('skips the chain loop entirely when singleTurn is set', async () => {
      // singleTurn is the autonomous-room flag: each handler invocation is one
      // character turn, the caller enqueues the next. Verify that no chained
      // turn fires, no chainComplete event is emitted (callers handle their
      // own lifecycle), and no turn-participant persistence happens.
      const repos = createMockRepos();
      const controller = { enqueue: jest.fn() } as any;
      const decideNextTurn = jest.fn();
      const persistTurnParticipant = jest.fn().mockResolvedValue(undefined);
      const processChainedMessage = jest.fn();

      await executeTurnChain({
        repos: repos as any,
        chatId: 'chat-1',
        userId: 'user-1',
        initialResult,
        initialContinueMode: false,
        controller,
        encoder,
        processChainedMessage,
        decideNextTurn,
        persistTurnParticipant,
        singleTurn: true,
      });

      expect(decideNextTurn).not.toHaveBeenCalled();
      expect(processChainedMessage).not.toHaveBeenCalled();
      expect(persistTurnParticipant).not.toHaveBeenCalled();
      expect(controller.enqueue).not.toHaveBeenCalled();
    });

    it('pauses the chat and stops when a chained turn throws', async () => {
      const repos = createMockRepos();
      const controller = { enqueue: jest.fn() } as any;
      const decideNextTurn = jest.fn().mockResolvedValue({
        chain: true,
        participantId: 'llm-1',
        characterName: 'Alice',
        reason: 'continue',
      });
      const persistTurnParticipant = jest.fn().mockResolvedValue(undefined);
      const processChainedMessage = jest.fn().mockRejectedValue(new Error('boom'));

      await executeTurnChain({
        repos: repos as any,
        chatId: 'chat-1',
        userId: 'user-1',
        initialResult,
        initialContinueMode: false,
        controller,
        encoder,
        processChainedMessage,
        decideNextTurn,
        persistTurnParticipant,
      });

      expect(repos.chats.update).toHaveBeenCalledWith('chat-1', { isPaused: true });
      expect(persistTurnParticipant).toHaveBeenCalledWith(repos, 'chat-1', null);
      // Bug 123: the safety-stop pause outlives the stream, so the event must
      // say it paused — `reason: 'error'` alone cannot (an empty response also
      // stops with 'error' and does NOT pause).
      expect(controller.enqueue).toHaveBeenCalledWith(expect.objectContaining({
        reason: 'error',
        nextSpeakerId: null,
        paused: true,
        failure: { characterName: 'Alice', reason: 'boom' },
      }));
    });

    it('does not flag an empty-response error stop as paused', async () => {
      const repos = createMockRepos();
      const controller = { enqueue: jest.fn() } as any;
      const decideNextTurn = jest.fn().mockResolvedValue({
        chain: true,
        participantId: 'llm-1',
        characterName: 'Alice',
        reason: 'continue',
      });
      const persistTurnParticipant = jest.fn().mockResolvedValue(undefined);
      const processChainedMessage = jest.fn().mockResolvedValue({
        ...initialResult,
        hasContent: false,
        messageId: null,
      });

      await executeTurnChain({
        repos: repos as any,
        chatId: 'chat-1',
        userId: 'user-1',
        initialResult,
        initialContinueMode: false,
        controller,
        encoder,
        processChainedMessage,
        decideNextTurn,
        persistTurnParticipant,
      });

      expect(repos.chats.update).not.toHaveBeenCalledWith('chat-1', { isPaused: true });
      expect(controller.enqueue).toHaveBeenCalledWith(expect.objectContaining({
        reason: 'error',
        paused: false,
      }));
    });

    it('flags a mid-chain paused decision as paused', async () => {
      const repos = createMockRepos();
      const controller = { enqueue: jest.fn() } as any;
      const decideNextTurn = jest.fn().mockResolvedValue({
        chain: false,
        participantId: null,
        reason: 'paused',
      });
      const persistTurnParticipant = jest.fn().mockResolvedValue(undefined);

      await executeTurnChain({
        repos: repos as any,
        chatId: 'chat-1',
        userId: 'user-1',
        initialResult,
        initialContinueMode: false,
        controller,
        encoder,
        processChainedMessage: jest.fn(),
        decideNextTurn,
        persistTurnParticipant,
      });

      expect(controller.enqueue).toHaveBeenCalledWith(expect.objectContaining({
        reason: 'paused',
        paused: true,
      }));
    });

    it('announces a paused stop when the INITIAL result is paused instead of returning silently (bug 123)', async () => {
      // Before the fix this path returned with no event and no log: the client
      // never refetched, so a stale "not paused" stuck until a reload, and each
      // user message drew exactly one reply. Now it emits the same `paused`
      // chain-complete a mid-chain pause decision does.
      const repos = createMockRepos();
      const controller = { enqueue: jest.fn() } as any;
      const decideNextTurn = jest.fn();
      const persistTurnParticipant = jest.fn().mockResolvedValue(undefined);
      const processChainedMessage = jest.fn();

      await executeTurnChain({
        repos: repos as any,
        chatId: 'chat-1',
        userId: 'user-1',
        initialResult: { ...initialResult, isPaused: true },
        initialContinueMode: false,
        controller,
        encoder,
        processChainedMessage,
        decideNextTurn,
        persistTurnParticipant,
      });

      expect(decideNextTurn).not.toHaveBeenCalled();
      expect(processChainedMessage).not.toHaveBeenCalled();
      expect(persistTurnParticipant).toHaveBeenCalledWith(repos, 'chat-1', null);
      expect(controller.enqueue).toHaveBeenCalledTimes(1);
      expect(controller.enqueue).toHaveBeenCalledWith(expect.objectContaining({
        reason: 'paused',
        nextSpeakerId: null,
        chainDepth: 0,
        paused: true,
      }));
    });

    it('stays silent for a paused single-character result (no chain to announce)', async () => {
      const repos = createMockRepos();
      const controller = { enqueue: jest.fn() } as any;

      await executeTurnChain({
        repos: repos as any,
        chatId: 'chat-1',
        userId: 'user-1',
        initialResult: { ...initialResult, isMultiCharacter: false, isPaused: true },
        initialContinueMode: false,
        controller,
        encoder,
        processChainedMessage: jest.fn(),
        decideNextTurn: jest.fn(),
        persistTurnParticipant: jest.fn(),
      });

      expect(controller.enqueue).not.toHaveBeenCalled();
    });

    it('lets singleTurn win over a paused initial result (the autonomous runner owns its lifecycle)', async () => {
      const repos = createMockRepos();
      const controller = { enqueue: jest.fn() } as any;
      const persistTurnParticipant = jest.fn();

      await executeTurnChain({
        repos: repos as any,
        chatId: 'chat-1',
        userId: 'user-1',
        initialResult: { ...initialResult, isPaused: true },
        initialContinueMode: false,
        controller,
        encoder,
        processChainedMessage: jest.fn(),
        decideNextTurn: jest.fn(),
        persistTurnParticipant,
        singleTurn: true,
      });

      expect(controller.enqueue).not.toHaveBeenCalled();
      expect(persistTurnParticipant).not.toHaveBeenCalled();
    });
  });

  describe('executeTurnChain — Turns mode', () => {
    const encoder = new TextEncoder();
    const housekeeping = {
      connectionProfile: { id: 'profile-1' },
      memoryChatSettings: { cheapLLMSettings: {} },
      characterIds: ['char-llm-1'],
    };
    const baseResult = {
      isMultiCharacter: true,
      hasContent: true,
      messageId: 'msg-1',
      userParticipantId: 'user-p-1',
      isPaused: false,
    };

    beforeEach(() => {
      (triggerTurnMemoryExtraction as jest.Mock).mockClear();
    });

    it('stops at the cycle boundary, queues memory extraction, and does not pause', async () => {
      const repos = createMockRepos();
      repos.chats.findById.mockResolvedValue({ turnMode: 'turns', isPaused: false });
      const controller = { enqueue: jest.fn() } as any;
      const decideNextTurn = jest
        .fn()
        .mockResolvedValueOnce({ chain: true, participantId: 'llm-1', characterName: 'Alice', reason: 'continue' })
        .mockResolvedValueOnce({ chain: true, participantId: 'llm-2', characterName: 'Bob', reason: 'continue' });
      const persistTurnParticipant = jest.fn().mockResolvedValue(undefined);
      const processChainedMessage = jest.fn().mockResolvedValue({
        ...baseResult,
        messageId: 'msg-2',
        closedCycle: true,
        sceneTrackingContext: housekeeping,
      });

      await executeTurnChain({
        repos: repos as any,
        chatId: 'chat-1',
        userId: 'user-1',
        initialResult: baseResult,
        initialContinueMode: false,
        controller,
        encoder,
        processChainedMessage,
        decideNextTurn,
        persistTurnParticipant,
      });

      expect(processChainedMessage).toHaveBeenCalledTimes(1);
      expect(decideNextTurn).toHaveBeenCalledTimes(1);
      expect(triggerTurnMemoryExtraction).toHaveBeenCalledWith(repos, expect.objectContaining({
        chatId: 'chat-1',
        connectionProfile: housekeeping.connectionProfile,
      }));
      expect(controller.enqueue).toHaveBeenCalledWith(expect.objectContaining({
        reason: 'turn_complete',
        paused: false,
        chainDepth: 1,
      }));
      expect(repos.chats.update).not.toHaveBeenCalledWith('chat-1', { isPaused: true });
    });

    it('ends before chaining when the INITIAL answer closed the cycle', async () => {
      const repos = createMockRepos();
      repos.chats.findById.mockResolvedValue({ turnMode: 'turns', isPaused: false });
      const controller = { enqueue: jest.fn() } as any;
      const decideNextTurn = jest.fn();
      const processChainedMessage = jest.fn();

      await executeTurnChain({
        repos: repos as any,
        chatId: 'chat-1',
        userId: 'user-1',
        initialResult: { ...baseResult, closedCycle: true, sceneTrackingContext: housekeeping as any },
        initialContinueMode: false,
        controller,
        encoder,
        processChainedMessage,
        decideNextTurn,
        persistTurnParticipant: jest.fn().mockResolvedValue(undefined),
      });

      expect(decideNextTurn).not.toHaveBeenCalled();
      expect(processChainedMessage).not.toHaveBeenCalled();
      expect(triggerTurnMemoryExtraction).toHaveBeenCalledTimes(1);
      expect(controller.enqueue).toHaveBeenCalledWith(expect.objectContaining({ reason: 'turn_complete', chainDepth: 0 }));
    });

    it('keeps chaining across a cycle boundary in Normal mode', async () => {
      const repos = createMockRepos();
      repos.chats.findById.mockResolvedValue({ turnMode: null, isPaused: false });
      const controller = { enqueue: jest.fn() } as any;
      const decideNextTurn = jest
        .fn()
        .mockResolvedValueOnce({ chain: true, participantId: 'llm-1', characterName: 'Alice', reason: 'continue' })
        .mockResolvedValueOnce({ chain: false, participantId: null, reason: 'user_turn' });
      const processChainedMessage = jest.fn().mockResolvedValue({ ...baseResult, closedCycle: true });

      await executeTurnChain({
        repos: repos as any,
        chatId: 'chat-1',
        userId: 'user-1',
        initialResult: { ...baseResult, closedCycle: true },
        initialContinueMode: false,
        controller,
        encoder,
        processChainedMessage,
        decideNextTurn,
        persistTurnParticipant: jest.fn().mockResolvedValue(undefined),
      });

      expect(decideNextTurn).toHaveBeenCalledTimes(2);
      expect(triggerTurnMemoryExtraction).not.toHaveBeenCalled();
      expect(controller.enqueue).not.toHaveBeenCalledWith(expect.objectContaining({ reason: 'turn_complete' }));
    });

    it('ends a round closed by a pass without queueing extraction when nothing was said', async () => {
      const repos = createMockRepos();
      repos.chats.findById.mockResolvedValue({ turnMode: 'turns', isPaused: false });
      const controller = { enqueue: jest.fn() } as any;
      const decideNextTurn = jest
        .fn()
        .mockResolvedValueOnce({ chain: true, participantId: 'llm-1', characterName: 'Alice', reason: 'continue' });
      const processChainedMessage = jest.fn().mockResolvedValue({
        ...baseResult, hasContent: false, skipped: true, messageId: null, closedCycle: true,
      });

      await executeTurnChain({
        repos: repos as any,
        chatId: 'chat-1',
        userId: 'user-1',
        initialResult: { ...baseResult, hasContent: false, skipped: true, messageId: null },
        initialContinueMode: false,
        controller,
        encoder,
        processChainedMessage,
        decideNextTurn,
        persistTurnParticipant: jest.fn().mockResolvedValue(undefined),
      });

      expect(triggerTurnMemoryExtraction).not.toHaveBeenCalled();
      expect(controller.enqueue).toHaveBeenCalledWith(expect.objectContaining({ reason: 'turn_complete' }));
    });
  });

  describe('persistTurnParticipantId', () => {
    it('calls repos.chats.update with lastTurnParticipantId', async () => {
      const repos = createMockRepos();
      await persistTurnParticipantId(repos as any, 'chat-1', 'participant-1');
      expect(repos.chats.update).toHaveBeenCalledWith('chat-1', { lastTurnParticipantId: 'participant-1' });
    });

    it('handles null participantId', async () => {
      const repos = createMockRepos();
      await persistTurnParticipantId(repos as any, 'chat-1', null);
      expect(repos.chats.update).toHaveBeenCalledWith('chat-1', { lastTurnParticipantId: null });
    });

    it('does not throw when update fails', async () => {
      const repos = createMockRepos();
      repos.chats.update.mockRejectedValue(new Error('DB error'));
      await expect(persistTurnParticipantId(repos as any, 'chat-1', 'p-1')).resolves.not.toThrow();
    });
  });
});
