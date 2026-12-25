import { By } from '@angular/platform-browser';

import type { GeneratedCharacterData } from '@/lib/ui/character/ai-wizard';
import type { Character } from '@/lib/ui/character/types';

import { clearBody } from '../../testing/dom';
import { button, dialog, text } from '../aurora/spec-harness';
import { answerConfirmations, PROFILES, streamed, tick } from '../character-new/spec-harness';
import { overwrittenFields } from './apply-wizard';
import { CharacterHeader } from './character-header';
import { blank, DETAIL, openPage, server, writes } from './spec-harness';

const LOOKS = { headAndShouldersPrompt: 'a', shortPrompt: 'b', mediumPrompt: 'c', longPrompt: 'd', completePrompt: 'e', fullDescription: 'f' };

/** Run the wizard from the page's header, ask for `fields`, and apply what it answers. */
async function applied(made: GeneratedCharacterData, fields: string[], row: Partial<Character> = {}, routes: object = {}) {
  const pretend = server(row, {
    'GET /api/v1/connection-profiles': PROFILES,
    'POST /api/v1/characters?action=ai-wizard-stream': streamed({ type: 'done', fullContent: made }),
    [`POST ${DETAIL}/prompts`]: ({ body }: { body: { name: string } }) => ({ prompt: { id: 'n1', ...body, isDefault: body.name === 'Default' } }),
    [`POST ${DETAIL}/scenarios`]: ({ body }: { body: object }) => ({ scenario: { id: 'n2', ...body } }),
    ...routes,
  } as never);
  const bed = await openPage(pretend.routes);
  (bed.fixture.debugElement.query(By.directive(CharacterHeader)).componentInstance as CharacterHeader).asked.emit('wizard');
  await bed.until(() => expect(dialog()?.querySelector('select')).toBeTruthy());
  for (const step of ['Next', 'Next', 'Review & Generate']) {
    if (step === 'Review & Generate') for (const field of fields) tick(field, dialog()!).click();
    await bed.until(() => expect(button(step).disabled).toBe(false));
    button(step).click();
    await bed.until(() => undefined);
  }
  button('Generate Character Content').click();
  await bed.until(() => button('Apply to Character'));
  return bed;
}

/** The writes after the wizard's own run. */
const kept = (bed: Awaited<ReturnType<typeof applied>>) => writes(bed).filter(({ asked }) => !asked.includes('ai-wizard-stream'));

describe('the AI Wizard on the character page', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('writes the text in one PUT, the prompt as a named one, and only the new scenarios', async () => {
    const bed = await applied(
      {
        title: 'The Ferry Keeper',
        systemPrompt: ' You are Ada. ',
        properties: { pronouns: { subject: 'she', object: 'her', possessive: 'her' }, aliases: ['Mags'] },
        scenarios: [{ title: 'Low tide', content: 'Mud and gulls.' }],
      },
      ['Title', 'Scenarios', 'System Prompt', 'Properties'],
      { aliases: ['Keeper'], scenarios: [{ id: 's1', title: 'The quay', content: 'Fog.' }] as never },
    );
    button('Apply to Character').click();
    await bed.until(() => expect(bed.toasts()).toContain('1 scenario created'));
    expect(kept(bed)).toEqual([
      {
        asked: `PUT ${DETAIL}`,
        body: { title: 'The Ferry Keeper', pronouns: { subject: 'she', object: 'her', possessive: 'her' }, aliases: ['Keeper', 'Mags'] },
      },
      { asked: `POST ${DETAIL}/prompts`, body: { name: 'Default', content: 'You are Ada.' } },
      { asked: `POST ${DETAIL}/scenarios`, body: { title: 'Low tide', content: 'Mud and gulls.' } },
    ]);
    expect(bed.toasts()).toEqual(['System prompt created', '1 scenario created']);
    expect(dialog()).toBeNull();
  });

  it('asks before the physical description takes the place of the one there, and keeps that one if told to', async () => {
    const made = { physicalDescription: LOOKS };
    const row = { physicalDescription: { fullDescription: 'Tall, with grey eyes.' } as never };
    const bed = await applied(made, ['Physical Description'], row);
    const asked = answerConfirmations(false);
    button('Apply to Character').click();
    await bed.until(() => expect(asked).toHaveBeenCalledTimes(1));
    expect(asked.mock.calls[0][0]).toMatchObject({ confirmLabel: 'Write over it', tone: 'danger' });
    expect((asked.mock.calls[0][0] as unknown as { body: string }).body).toContain('Physical Description');
    await bed.until(() => expect(dialog()).toBeNull());
    expect(kept(bed)).toEqual([]);
  });

  it('writes over it once told to', async () => {
    const bed = await applied({ physicalDescription: LOOKS }, ['Physical Description'], { physicalDescription: { fullDescription: 'Tall.' } as never });
    answerConfirmations(true);
    button('Apply to Character').click();
    await bed.until(() => expect(bed.toasts()).toEqual(['Physical description saved']));
    expect(kept(bed)).toEqual([{ asked: `PUT ${DETAIL}`, body: { physicalDescription: LOOKS } }]);
  });

  it('says what could not be saved', async () => {
    const bed = await applied({ scenarios: [{ title: 'Low tide', content: 'Mud.' }] }, ['Scenarios'], {}, {
      [`POST ${DETAIL}/scenarios`]: () => new Response('{}', { status: 500 }),
    });
    button('Apply to Character').click();
    await bed.until(() => expect(bed.toasts()).toEqual(['1 scenario could not be saved.']));
  });
});

describe('overwrittenFields', () => {
  it('names what holds something else now, and nothing that is empty or the same', () => {
    const row = blank({ title: 'Keeper', identity: ' The same. ', physicalDescription: { shortPrompt: ' ' } as never });
    const made = { title: 'Ferrywoman', identity: 'The same.', personality: 'Dry.', physicalDescription: LOOKS };
    expect(overwrittenFields(made, row)).toEqual(['title']);
    expect(overwrittenFields(made, { ...row, physicalDescription: { shortPrompt: 'tall' } as never })).toEqual(['title', 'physicalDescription']);
  });
});
