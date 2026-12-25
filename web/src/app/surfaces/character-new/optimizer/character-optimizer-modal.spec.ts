import type { OptimizerSuggestion } from '@/lib/ui/character/optimizer';

import { clearBody } from '../../../testing/dom';
import { jsonResponse } from '../../../testing/query-harness';
import { button, buttons, dialog, field, text, type } from '../../aurora/spec-harness';
import { answerConfirmations, eventStream, show, streamed, tick } from '../spec-harness';
import { frequencyBadge } from './analysis-summary';
import { CharacterOptimizerModal } from './character-optimizer-modal';
import { asText } from './suggestion-text';

const STREAM = 'POST /api/v1/characters/c1?action=optimize-stream';
const ROW = 'GET /api/v1/characters/c1';
const PUT = 'PUT /api/v1/characters/c1';
const PROMPTS = 'POST /api/v1/characters/c1/prompts';

const suggest = (id: string, fields: Partial<OptimizerSuggestion> = {}): OptimizerSuggestion => ({
  id,
  field: 'identity',
  currentValue: `old ${id}`,
  proposedValue: `new ${id}`,
  rationale: `why ${id}`,
  significance: 0.7,
  memoryExcerpts: [],
  ...fields,
});

const TWO = [suggest('a'), suggest('b', { field: 'personality', currentValue: '', significance: 0.1, memoryExcerpts: ['She laughed.'] })];

async function open(routes: object = {}, inputs: object = {}) {
  const bed = await show(CharacterOptimizerModal, {
    routes: { [ROW]: { character: { id: 'c1', aliases: ['Keeper'] } }, [PUT]: { character: {} }, ...routes } as never,
    inputs: {
      characterId: 'c1',
      characterName: 'Maud',
      profiles: [{ id: 'p1', name: 'House model' }, { id: 'p2', name: 'Fine model' }],
      defaultConnectionProfileId: 'p2',
      vaultAvailable: true,
      ...inputs,
    },
    outputs: ['applied', 'closed'],
  });
  const press = async (name: string) => {
    await bed.until(() => expect(button(name).disabled).toBe(false));
    button(name).click();
    await bed.until(() => undefined);
  };
  /** Run it over `suggestions`, to the review. */
  const review = async () => {
    await press('Commence Refinement');
    await bed.until(() => button('Accept'));
  };
  return { ...bed, press, review };
}

const words = () => text(dialog());
const amending = () => document.querySelector<HTMLTextAreaElement>('textarea')!;

describe('CharacterOptimizerModal', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('reads as written before a run, entities and all', async () => {
    await open();
    for (const line of [
      'Refine from Memories & Instructions',
      'Maud — Configure & commence the refinement proceedings',
      'This instrument shall propose refinements to every corner of the character’s profile — fields, scenarios, system prompts, appearance, wardrobe and aliases — upon whichever grounds you furnish: the patterns of behaviour recorded in their Commonplace Book, your own written instructions, or both together. You shall review each proposal and accept, reject, or amend it as your editorial judgement sees fit.',
      'Draw upon the character’s most-reinforced memories as well. Untick to refine from your instructions alone.',
      'In lieu of applying amendments directly, the proceedings shall be inscribed as a markdown dossier in the character’s vault — at Suggestions/refinement-<timestamp>.md — so that author and character may review and debate the proposals at leisure before any are commissioned.',
    ]) {
      expect(words()).toContain(line);
    }
    expect(amending().placeholder).toBe(
      'e.g. “She has left the navy and now runs a bookshop in Bath; rewrite everything to suit, and soften her temper considerably.”',
    );
    expect(field<HTMLInputElement>('Search Query').placeholder).toBe('e.g. “betrayal” or “relationship with the duke”');
    expect(field<HTMLSelectElement>('Select AI Model').value).toBe('p2');
  });

  it('says where to make a connection profile when there is none', async () => {
    await open({}, { profiles: [] });
    expect(words()).toContain(
      'The refinement proceedings require an AI connection profile to be configured. Please visit The Foundry’s Connection Profiles section to establish one before proceeding.',
    );
    expect(button('Commence Refinement').disabled).toBe(true);
  });

  it('wants memories or instructions, and sends what was chosen', async () => {
    const bed = await open({ [STREAM]: streamed({ type: 'done', suggestions: [] }) });
    tick('Consult the Commonplace Book').click();
    await bed.until(() => expect(words()).toContain('With the Commonplace Book closed, the automata require instructions to proceed.'));
    expect(button('Commence Refinement').disabled).toBe(true);
    type(amending(), ' Soften her temper. ');
    await bed.press('Commence Refinement');
    await bed.until(() => expect(words()).toContain('No refinements were deemed necessary'));
    expect(bed.asked(STREAM)[0].body).toEqual({
      connectionProfileId: 'p2',
      outputMode: 'apply',
      maxMemories: 30,
      searchQuery: '',
      useSemanticSearch: true,
      sinceDate: null,
      beforeDate: null,
      useMemories: false,
      instructions: 'Soften her temper.',
    });
  });

  it('shows the run as it goes', async () => {
    const stream = eventStream();
    const bed = await open({ [STREAM]: stream.answer });
    await bed.press('Commence Refinement');
    const pass = (index: number, label: string) => ({ kind: 'general', label, index, total: 3 });
    stream.send(
      { type: 'step_start', step: 'loading' },
      { type: 'step_complete', step: 'loading', memoryCount: 30, filteredCount: 41 },
      { type: 'step_start', step: 'analyzing' },
      { type: 'step_complete', step: 'analyzing', analysis: { summary: 'Dry, and kind.', behavioralPatterns: [{ pattern: 'Laughs last', evidence: 'Twice.', frequency: 'Often' }] } },
      { type: 'step_start', step: 'generating' },
      { type: 'substep_start', subStep: pass(1, 'Wardrobe') },
      { type: 'substep_start', subStep: pass(0, 'General') },
    );
    await bed.until(() => expect(words()).toContain('0 of 3 passes finished — now at work on: General · Wardrobe'));
    for (const line of ['41 memoirs matched; top 30 selected for analysis', 'Dry, and kind.', '30 memories consulted', 'Laughs last Often Twice.', 'Observed Behavioural Tendencies']) {
      expect(words()).toContain(line);
    }
    expect(button('Close').disabled).toBe(true);
    stream.send({ type: 'substep_complete', subStep: pass(0, 'General'), partialSuggestions: [suggest('a')] });
    await bed.until(() => expect(words()).toContain('1 of 3 passes finished — now at work on: Wardrobe'));
    stream.finish({ type: 'done', suggestions: TWO });
    await bed.until(() => expect(words()).toContain('Review 2 proposed amendments'));
  });

  it('writes what was accepted and nothing else, then says so to the page', async () => {
    const bed = await open({ [STREAM]: streamed({ type: 'done', suggestions: TWO }) });
    await bed.review();
    expect(words()).toContain('Identity Proposal 1 of 2 High Significance');
    await bed.press('Accept');
    await bed.press('Next');
    expect(words()).toContain('Personality Proposal 2 of 2 Minor Significance');
    expect(words()).toContain('(This field is presently unoccupied — the suggestion would furnish it anew)');
    await bed.press('Consult the evidence (1 excerpt)');
    expect(words()).toContain('“She laughed.”');
    await bed.press('Reject');
    expect(words()).toContain('2 of 2 reviewed');
    expect(words()).toContain('1 change accepted so far');
    await bed.press('Review Changes');
    expect(words()).toContain('1 Amendment Awaiting Commission');
    expect(bed.asked(PUT)).toHaveLength(0);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      button('Apply 1 Change').click();
      await vi.advanceTimersByTimeAsync(100);
      expect(bed.asked(PUT).map(({ body }) => body)).toEqual([{ identity: 'new a' }]);
      expect(bed.heard).toEqual([]);
      await vi.advanceTimersByTimeAsync(1500);
      expect(bed.heard).toEqual([['applied', undefined]]);
    } finally {
      vi.useRealTimers();
    }
    await bed.until(() =>
      expect(words()).toContain('The amendments have been inscribed into Maud’s permanent record with all due ceremony. The character is now the beneficiary of your editorial wisdom.'),
    );
  });

  it('keeps an amendment with its own proposal, there when the reader comes back', async () => {
    const bed = await open({ [STREAM]: streamed({ type: 'done', suggestions: TWO }) });
    await bed.review();
    await bed.press('Edit & Accept');
    expect(amending().value).toBe('new a');
    type(amending(), 'My own words');
    await bed.press('Next');
    expect(amending()).toBeNull();
    expect(words()).toContain('new b');
    await bed.press('Previous');
    expect(amending().value).toBe('My own words');
    await bed.press('Accept Amended Version');
    expect(words()).toContain('Your Amended Wording My own words');
    // Pressing what says it is accepted as edited does not put the model's wording back.
    await bed.press('Accepted (Edited)');
    expect(words()).toContain('Your Amended Wording My own words');
  });

  it('refuses an image prompt over its limit', async () => {
    const looks = suggest('p', { field: 'physicalDescription', subId: 'shortPrompt', subName: 'Short Prompt' });
    const bed = await open({ [STREAM]: streamed({ type: 'done', suggestions: [looks] }) });
    await bed.review();
    await bed.press('Edit & Accept');
    type(amending(), 'x'.repeat(351));
    await bed.until(() => expect(words()).toContain('351/350'));
    expect(button('Accept Amended Version').disabled).toBe(true);
    expect(amending().getAttribute('aria-invalid')).toBe('true');
    type(amending(), 'x'.repeat(350));
    await bed.until(() => expect(button('Accept Amended Version').disabled).toBe(false));
  });

  it('says what did not land, does not make the rest twice, and has the page read itself again', async () => {
    const created = [
      suggest('n1', { field: 'systemPrompt', currentValue: '', name: 'Plain speech' }),
      suggest('n2', { field: 'systemPrompt', currentValue: '', name: 'Storm voice' }),
    ];
    let refused = true;
    const bed = await open({
      [STREAM]: streamed({ type: 'done', suggestions: created }),
      [PROMPTS]: ({ body }: { body: { name: string } }) =>
        body.name === 'Storm voice' && refused ? new Response('{}', { status: 500 }) : { prompt: body },
    });
    await bed.review();
    await bed.press('Accept');
    await bed.press('Next');
    await bed.press('Accept');
    await bed.press('Review Changes');
    await bed.press('Apply 2 Changes');
    await bed.until(() => expect(words()).toContain('The new system prompt "Storm voice" could not be saved.'));
    refused = false;
    await bed.press('Apply 2 Changes');
    await bed.until(() => expect(words()).toContain('Refinements Commissioned'));
    expect(bed.asked(PROMPTS).map(({ body }) => (body as { name: string }).name)).toEqual(['Plain speech', 'Storm voice', 'Storm voice']);
    button('Close').click();
    expect(bed.heard).toEqual([['applied', undefined]]);
  });

  it('says that a run broke off, and reviews what had come of it (#811)', async () => {
    const bed = await open({ [STREAM]: streamed({ type: 'step_start', step: 'loading' }) });
    type(amending(), 'Soften her temper.');
    await bed.press('Commence Refinement');
    await bed.until(() => expect(words()).toContain('The refinement broke off before it was finished — do try again.'));
    await bed.press('Back');
    clearBody();

    const partly = await open({ [STREAM]: streamed({ type: 'substep_complete', subStep: { index: 0, total: 2, label: 'General' }, partialSuggestions: [suggest('a')] }) });
    await partly.review();
    expect(partly.toasts()).toEqual([expect.stringContaining('The refinement broke off')]);
  });

  const CUT_OFF = [{ label: 'System prompt: Default', error: 'The model ran out of room.' }];

  it('does not call a run finished when some passes failed and none proposed anything (#916)', async () => {
    const bed = await open({ [STREAM]: streamed({ type: 'done', suggestions: [], failedPasses: CUT_OFF }) });
    type(amending(), 'Soften her temper.');
    await bed.press('Commence Refinement');
    await bed.until(() => expect(words()).toContain('System prompt: Default: The model ran out of room.'));
    expect(words()).not.toContain('splendidly rendered');
    await bed.press('Back');
    expect(amending().value).toBe('Soften her temper.');
  });

  it('reviews what the other passes proposed, and names the ones that failed (#916)', async () => {
    const bed = await open({ [STREAM]: streamed({ type: 'done', suggestions: TWO, failedPasses: CUT_OFF }) });
    await bed.review();
    expect(bed.toasts()).toEqual([expect.stringContaining('System prompt: Default')]);
    // The toast goes; the reason stays with the review.
    expect(words()).toContain('System prompt: Default: The model ran out of room.');
  });

  it('lists the failed passes beside a dossier (#916)', async () => {
    const bed = await open({
      [STREAM]: streamed({ type: 'done', suggestions: TWO, suggestionsFilePath: 'Suggestions/refinement-1.md', failedPasses: CUT_OFF }),
    });
    tick('Save as suggestions in the vault').click();
    await bed.press('Commence Refinement');
    await bed.until(() => expect(words()).toContain('Suggestions Inscribed'));
    expect(words()).toContain('System prompt: Default: The model ran out of room.');
  });

  it('gives the instructions back when a run fails', async () => {
    const bed = await open({ [STREAM]: () => jsonResponse({ error: 'The model is out.' }, 502) });
    type(amending(), 'Soften her temper.');
    await bed.press('Commence Refinement');
    await bed.until(() => expect(words()).toContain('The model is out.'));
    await bed.press('Back');
    expect(amending().value).toBe('Soften her temper.');
  });

  it('announces a dossier written to the vault, and offers nothing to apply', async () => {
    const bed = await open({
      [STREAM]: streamed(
        { type: 'step_complete', step: 'generating', suggestions: TWO },
        { type: 'suggestions_file_written', suggestionsFilePath: 'Suggestions/refinement-1.md' },
        { type: 'done', suggestions: TWO, suggestionsFilePath: 'Suggestions/refinement-1.md' },
      ),
    });
    tick('Save as suggestions in the vault').click();
    await bed.press('Commence Refinement');
    await bed.until(() =>
      expect(words()).toContain(
        'A dossier of 2 proposals have been deposited in Maud’s vault. Author and character are invited to peruse, deliberate, and commission refinements in their own good time.',
      ),
    );
    expect(words()).toContain('Suggestions/refinement-1.md');
    expect(bed.asked(STREAM)[0].body).toMatchObject({ outputMode: 'suggestions-file' });
    expect(buttons('Review & Apply Changes')).toHaveLength(0);
  });

  it('asks before closing loses a review; Cancel at the start does not', async () => {
    const bed = await open({ [STREAM]: streamed({ type: 'done', suggestions: TWO }) });
    const asked = answerConfirmations(false);
    await bed.review();
    button('Close').click();
    await bed.until(() => expect(asked).toHaveBeenCalledTimes(1));
    expect(bed.heard).toEqual([]);
  });

  it('closes on Cancel', async () => {
    const bed = await open();
    await bed.press('Cancel');
    expect(bed.heard).toEqual([['closed', undefined]]);
  });
});

it('frequencyBadge reads the model’s words', () => {
  expect(['Very often', 'Sometimes', 'Rarely', 'Once', undefined].map(frequencyBadge)).toEqual([
    'qt-badge-info',
    'qt-badge-warning',
    'qt-badge-outline',
    'qt-badge-secondary',
    'qt-badge-secondary',
  ]);
});

it('asText makes a string of whatever came', () => {
  expect([asText('a'), asText(null), asText(2), asText({ a: 1 })]).toEqual(['a', '', '2', '{"a":1}']);
});
