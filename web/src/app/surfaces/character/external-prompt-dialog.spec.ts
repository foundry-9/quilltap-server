import { clearBody } from '../../testing/dom';
import { button, field, mountAurora, text } from '../aurora/spec-harness';
import { ExternalPromptDialog } from './external-prompt-dialog';
import { DETAIL, choose, refusal, writes } from './spec-harness';

const GENERATE = `POST ${DETAIL}?action=generate-external-prompt`;
const PROFILES = {
  profiles: [
    { id: 'p1', name: 'The Oracle', provider: 'OPENAI', modelName: 'm1', isDefault: false },
    { id: 'p2', name: 'The Scribe', provider: 'OPENAI', modelName: 'm2', isDefault: true },
  ],
};

async function show(answer: object, inputs: object = {}) {
  const bed = await mountAurora(ExternalPromptDialog, {
    routes: { 'GET /api/v1/connection-profiles': PROFILES, [GENERATE]: answer as never },
    inputs: {
      characterId: 'c1',
      characterName: 'Ada',
      systemPrompts: [
        { id: 's1', name: 'Plain', content: '', isDefault: false },
        { id: 's2', name: 'Formal', content: '', isDefault: true },
      ],
      scenarios: [{ id: 'sc1', title: 'The Midnight Train', content: '' }],
      ...inputs,
    },
  });
  const generated = vi.fn();
  bed.fixture.componentInstance.generated.subscribe(generated);
  await bed.until(() => expect(field('LLM Connection Profile *')).toBeTruthy());
  return { bed, generated };
}

describe('qt-external-prompt-dialog', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
  });

  it('starts from the defaults and sends what was chosen', async () => {
    const { bed, generated } = await show({ prompt: 'You are Ada.' });
    expect(field<HTMLSelectElement>('LLM Connection Profile *').value).toBe('p2');
    expect(field<HTMLSelectElement>('System Prompt *').value).toBe('s2');
    choose(field('Scenario (Optional)'), 'sc1');
    button('Generate Prompt').click();
    await bed.until(() => expect(generated).toHaveBeenCalledWith('You are Ada.'));
    expect(writes(bed)).toEqual([
      { asked: GENERATE, body: { connectionProfileId: 'p2', systemPromptId: 's2', maxTokens: 4000, scenarioId: 'sc1' } },
    ]);
  });

  it('cannot go ahead with no system prompt, and says so', async () => {
    await show({}, { systemPrompts: [], scenarios: [] });
    expect(text(document.body)).toContain('This character has no system prompts. Add one first.');
    expect(button('Generate Prompt').disabled).toBe(true);
  });

  it('keeps the dialog up with the reason when it fails', async () => {
    const { bed, generated } = await show(refusal('The Scribe is out', 502));
    button('Generate Prompt').click();
    await bed.until(() => expect(text(document.body)).toContain('The Scribe is out'));
    expect(generated).not.toHaveBeenCalled();
    expect(button('Generate Prompt').disabled).toBe(false);
  });
});
