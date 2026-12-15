/**
 * "Use the scene" (#594): the story-background crafter, given the user's
 * brief, writes the picture the brief asks for — the brief governs — and
 * takes the people, clothes and place from the scene. Without a brief it is
 * the backdrop crafter exactly as before.
 *
 * executeCheapLLMTask is mocked so the messages handed to the cheap LLM can be
 * read. Every name here is invented.
 */

// ── Subject ───────────────────────────────────────────────────────────────────
import { craftStoryBackgroundPrompt } from '../image-scene-tasks';

// ── Mocks ─────────────────────────────────────────────────────────────────────
jest.mock('../core-execution', () => ({
  executeCheapLLMTask: jest.fn(),
}));

// ── Imports (after mocks) ─────────────────────────────────────────────────────
import { executeCheapLLMTask } from '../core-execution';
import type { CheapLLMSelection } from '@/lib/llm/cheap-llm';

const SELECTION = { provider: 'OPENAI', modelName: 'gpt-test', connectionProfileId: 'p-1', isLocal: false } as unknown as CheapLLMSelection;

const BASE = {
  sceneContext: 'The Glasshouse: a conservatory at evening, rain on the panes',
  characters: [
    { name: 'Corvina', description: 'A woman, tall, grey wool coat' },
    { name: 'Tobiah', description: 'A man, waistcoat, rolled sleeves' },
  ],
  provider: 'OPENAI',
};

function lastMessages(): { system: string; user: string } {
  const calls = jest.mocked(executeCheapLLMTask).mock.calls;
  const messages = calls[calls.length - 1][1] as Array<{ role: string; content: string }>;
  return {
    system: messages.find((m) => m.role === 'system')!.content,
    user: messages.find((m) => m.role === 'user')!.content,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(executeCheapLLMTask).mockImplementation(
    async (_sel, _msgs, _uid, parse) => ({ success: true, result: (parse as (c: string) => unknown)('out') }) as never,
  );
});

describe('craftStoryBackgroundPrompt with a brief', () => {
  it('leads with the brief, says it governs, and names the figures it pins', async () => {
    await craftStoryBackgroundPrompt(
      { ...BASE, brief: 'The two of them at the window, seen from outside, at dusk', briefFigures: ['Corvina'] },
      SELECTION,
      'user-1',
      'chat-1',
    );
    const { system, user } = lastMessages();

    expect(user.startsWith('BRIEF (the picture to make — this governs):\nThe two of them at the window')).toBe(true);
    expect(user).toContain('The brief names, and the picture must show: Corvina');
    expect(user).toContain('Characters present (what each looks like and is wearing right now):');
    expect(user).toContain('Create the prompt for the picture the brief asks for:');
    expect(system).toContain('The brief governs');
    // Not a backdrop: neither its framing rule nor its worked examples.
    expect(system).not.toContain('This is for a BACKGROUND image');
    expect(system).not.toContain('GOOD EXAMPLE OUTPUT');
    // The Concierge's concealment and the aesthetic rules stand unchanged.
    expect(system).toContain('cinematic concealment');
    expect(system).toContain('AESTHETIC & DEPICTION GUIDELINES:');
  });

  it('without a brief the backdrop crafter is as it was', async () => {
    await craftStoryBackgroundPrompt(BASE, SELECTION, 'user-1', 'chat-1');
    const { system, user } = lastMessages();

    expect(user.startsWith('Scene context: ')).toBe(true);
    expect(user).toContain('Characters to include as figures in the scene:');
    expect(user).toContain('Create the atmospheric background prompt:');
    expect(system).toContain('This is for a BACKGROUND image');
    expect(system).toContain('contradict them.\n\nGOOD EXAMPLE OUTPUT:');
  });
});
