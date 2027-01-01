import { clearBody } from '../../../testing/dom';
import { jsonResponse } from '../../../testing/query-harness';
import { button, buttons, dialog, text, type } from '../../aurora/spec-harness';
import { SummonFromLoreDialog } from '../../aurora/summon-from-lore-dialog';
import { answerConfirmations, eventStream, show, streamed, tick } from '../spec-harness';
import { SummonFromLoreModal } from './summon-from-lore-modal';
import { SummonWizard } from './summon-wizard';

const STREAM = 'POST /api/v1/system/tools?action=ai-import-stream';
const IMPORT = 'POST /api/v1/system/tools?action=import-execute';
const UPLOAD = 'POST /api/v1/files?action=upload';

const RESULT = { manifest: { format: 'quilltap-export' }, data: { characters: [{ name: 'Maud: Keeper' }] } };
const STEPS = {
  character_basics: { name: 'Maud: Keeper', title: 'The rival', identity: 'The ferry keeper.', description: 'x'.repeat(250) },
  system_prompts: [{ name: 'Default', content: 'You are Maud.' }],
  pronouns: { subject: 'she', object: 'her', possessive: 'her' },
  aliases: ['Mags', 'Keeper'],
  physical_descriptions: {},
  wardrobe_items: [{ title: 'Oilskin' }, { title: 'Rig', components: ['Oilskin'] }],
  memories: [{}, {}],
};
const DONE = { type: 'done', result: RESULT, stepResults: STEPS, errors: { chats: 'No voice found' } };
const MADE = { [STREAM]: streamed(DONE), [IMPORT]: { success: true, imported: { characters: 1, memories: 2 }, warnings: ['A tag was dropped.'], importedCharacterIds: ['n1'] } };

async function open(routes: object = {}, component: typeof SummonWizard | typeof SummonFromLoreModal | typeof SummonFromLoreDialog = SummonWizard) {
  const bed = await show(component as typeof SummonWizard, { routes: routes as never, outputs: ['summoned', 'closed'] });
  await bed.until(() => expect(document.querySelector('textarea')).not.toBeNull());
  const press = async (name: string) => {
    await bed.until(() => expect(button(name).disabled).toBe(false));
    button(name).click();
    await bed.until(() => undefined);
  };
  /** Paste some lore and run, to the review. */
  const review = async () => {
    type(document.querySelector('textarea')!, 'Maud keeps the ferry.');
    await press('Next');
    await press('Generate Character');
    await bed.until(() => button('Import Character'));
  };
  return { ...bed, press, review };
}

const words = () => text(document.body);
const HEADING = 'Not every page of the source material reached the model:';
const LONG = { filename: 'long.txt', kind: 'cut', detail: 'Only the first 50,000 characters were read; the rest never left the valise.' };
const TORN = { filename: 'torn.pdf', kind: 'skipped', detail: 'Failed to extract PDF content (no text found)' };
const noted = (note: object) => ({ type: 'source_note', note });
/** The notices about source files on the page, each as it reads. */
const notices = () => [...document.querySelectorAll('[role="status"]')].map((one) => text(one)).filter((one) => one.startsWith(HEADING));

describe('SummonWizard', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('wants something to go on, and takes files and text', async () => {
    let sent = 0;
    const bed = await open({ [UPLOAD]: () => ({ data: { id: `f${++sent}` } }) });
    expect(button('Next').disabled).toBe(true);
    const drop = document.querySelector('[aria-label^="Choose source files"]')!;
    const event = new Event('drop', { cancelable: true }) as Event & { dataTransfer?: object };
    event.dataTransfer = { files: [new File(['abc'], 'lore.md'), new File(['x'], 'face.png', { type: 'image/png' })] };
    drop.dispatchEvent(event);
    await bed.until(() => expect(words()).toContain('lore.md (3 B)'));
    expect(words()).not.toContain('face.png');
    expect(button('Next').disabled).toBe(false);
    await bed.press('Remove');
    expect(button('Next').disabled).toBe(true);
  });

  it('says which file would not go up', async () => {
    const bed = await open({ [UPLOAD]: () => new Response('', { status: 500 }) });
    const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
    Object.defineProperty(input, 'files', { value: [new File(['abc'], 'lore.md')] });
    input.dispatchEvent(new Event('change'));
    await bed.until(() => expect(words()).toContain('Failed to upload lore.md'));
  });

  it('takes the others when one file will not go up (#811)', async () => {
    let sent = 0;
    const bed = await open({
      [UPLOAD]: () => (++sent === 2 ? jsonResponse({ error: 'Too heavy to lift.' }, 413) : { data: { id: `f${sent}` } }),
    });
    const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
    Object.defineProperty(input, 'files', { value: ['one.md', 'two.md', 'three.md'].map((name) => new File(['abc'], name)) });
    input.dispatchEvent(new Event('change'));
    await bed.until(() => expect(words()).toContain('three.md (3 B)'));
    expect(words()).toContain('one.md (3 B)');
    expect(words()).not.toContain('two.md (3 B)');
    expect(text(document.querySelector('[role=alert]'))).toBe('Failed to upload two.md: Too heavy to lift.');
    expect(button('Next').disabled).toBe(false);
  });

  it('runs on what was given, step by step', async () => {
    const stream = eventStream();
    const bed = await open({ [STREAM]: stream.answer });
    type(document.querySelector('textarea')!, 'Maud keeps the ferry.');
    await bed.press('Next');
    expect(words()).toContain("Create a sample conversation demonstrating the character's voice");
    tick('Generate Memories').click();
    tick('Generate Example Chat').click();
    await bed.press('Generate Character');
    expect(bed.asked(STREAM)[0].body).toEqual({
      profileId: 'p2',
      sourceFileIds: [],
      sourceText: 'Maud keeps the ferry.',
      includeMemories: false,
      includeChats: true,
    });
    expect(words()).toContain('○ Creating Example Chat');
    expect(words()).not.toContain('Generating Memories');
    expect(buttons('Retry')).toHaveLength(0);
    stream.send(
      { type: 'step_start', step: 'pronouns' },
      { type: 'step_complete', step: 'character_basics', snippet: 'Maud' },
      { type: 'step_error', step: 'wardrobe_items', error: 'No clothes found' },
    );
    await bed.until(() => expect(words()).toContain('✓ Extracting Character Basics Maud'));
    expect(words()).toContain('⚠ Generating Wardrobe No clothes found');
    expect(words()).toContain('● Determining Pronouns & Aliases');
    stream.end();
    await bed.until(() => expect(words()).toContain('The generation ended before it finished — do try again.'));
    expect(button('Retry').disabled).toBe(false);
    await bed.press('Back');
    await bed.press('Back');
    expect(document.querySelector('textarea')!.value).toBe('Maud keeps the ferry.');
  });

  it('shows what was made, and makes nothing until it is told to', async () => {
    const bed = await open(MADE);
    await bed.review();
    for (const line of [
      'Name: Maud: Keeper',
      'Pronouns: she/her/her',
      'Aliases: Mags, Keeper',
      `${'x'.repeat(197)}...`,
      'System Prompt: Default',
      'Physical descriptions: 5 variants',
      'Wardrobe: 2 item(s), 1 outfit(s)',
      'Memories: 2',
      'Some steps had issues (non-critical): Example Chat: No voice found',
    ]) {
      expect(words()).toContain(line);
    }
    expect(bed.asked(IMPORT)).toHaveLength(0);
    await bed.press('Import Character');
    await bed.until(() => expect(words()).toContain('Maud: Keeper has been imported successfully. (3 entities imported)'));
    expect(words()).toContain('A tag was dropped.');
    expect(bed.asked(IMPORT)[0].body).toEqual({ exportData: RESULT, options: { conflictStrategy: 'duplicate', importMemories: true } });
    expect(bed.heard).toEqual([['summoned', ['n1']]]);
  });

  it('says why an import failed, and keeps the character to try again', async () => {
    const bed = await open({ ...MADE, [IMPORT]: () => jsonResponse({ error: 'The vault is shut.' }, 500) });
    await bed.review();
    await bed.press('Import Character');
    await bed.until(() => expect(text(document.querySelector('[role=alert]'))).toBe('The vault is shut.'));
    expect(button('Import Character').disabled).toBe(false);
    expect(bed.heard).toEqual([['summoned', []]]);
  });

  it('saves the character to a file named for them', async () => {
    const bed = await open(MADE);
    await bed.review();
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} }));
    const saved: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      saved.push(this.download);
    });
    await bed.press('Export as .qtap');
    await bed.until(() => expect(saved).toEqual(['Maud Keeper.qtap']));
  });

  it('goes back for more with everything kept, and asks before it starts over', async () => {
    const bed = await open(MADE);
    await bed.review();
    await bed.press('Add More & Regenerate');
    expect(document.querySelector('textarea')!.value).toBe('Maud keeps the ferry.');
    await bed.press('Next');
    await bed.press('Generate Character');
    await bed.until(() => button('Start Over'));
    const asked = answerConfirmations(false);
    await bed.press('Start Over');
    expect(asked).toHaveBeenCalledTimes(1);
    expect(button('Import Character')).toBeDefined();
    asked.mockResolvedValue(true);
    await bed.press('Start Over');
    await bed.until(() => expect(document.querySelector('textarea')?.value).toBe(''));
  });

  it('says above the steps what was cut or left out, as it is heard', async () => {
    const stream = eventStream();
    const bed = await open({ [STREAM]: stream.answer });
    type(document.querySelector('textarea')!, 'Maud keeps the ferry.');
    await bed.press('Next');
    await bed.press('Generate Character');
    expect(notices()).toEqual([]);
    stream.send({ type: 'start' }, noted(LONG), noted(TORN), { type: 'step_start', step: 'character_basics' });
    await bed.until(() => expect(words()).toContain('● Extracting Character Basics'));
    expect(notices()).toEqual([`${HEADING} long.txt: ${LONG.detail} torn.pdf: ${TORN.detail}`]);
    expect(words().indexOf(HEADING)).toBeLessThan(words().indexOf('Extracting Character Basics'));
    stream.end();
    await bed.until(() => expect(button('Retry').disabled).toBe(false));
    expect(notices()).toHaveLength(1);
  });

  it('says it again over the review, until the character is brought in', async () => {
    const bed = await open({ ...MADE, [STREAM]: streamed(noted(LONG), DONE) });
    await bed.review();
    expect(notices()).toEqual([`${HEADING} long.txt: ${LONG.detail}`]);
    expect(words().indexOf(HEADING)).toBeLessThan(words().indexOf('Character Summary'));
    await bed.press('Import Character');
    await bed.until(() => expect(words()).toContain('Import Successful!'));
    expect(notices()).toEqual([]);
  });

  it('forgets the notices of one run when the next one leaves nothing out', async () => {
    let runs = 0;
    const bed = await open({ [STREAM]: () => (++runs === 1 ? streamed(noted(LONG), DONE) : streamed(DONE))() });
    await bed.review();
    expect(notices()).toHaveLength(1);
    await bed.press('Add More & Regenerate');
    await bed.review();
    expect(runs).toBe(2);
    expect(notices()).toEqual([]);
  });

  it('keeps the notices of the character under review when a later run fails', async () => {
    let runs = 0;
    const bed = await open({
      [STREAM]: () => (++runs === 1 ? streamed(noted(LONG), DONE) : streamed(noted(TORN), { type: 'done', error: 'The model balked', errors: {} }))(),
    });
    await bed.review();
    await bed.press('Add More & Regenerate');
    await bed.press('Next');
    await bed.press('Generate Character');
    await bed.until(() => expect(words()).toContain('The model balked'));
    expect(notices()).toEqual([`${HEADING} torn.pdf: ${TORN.detail}`]);
    await bed.press('Review Results');
    expect(notices()).toEqual([`${HEADING} long.txt: ${LONG.detail}`]);
  });

  it('stops the run when it goes', async () => {
    const stream = eventStream();
    const bed = await open({ [STREAM]: stream.answer });
    type(document.querySelector('textarea')!, 'Maud keeps the ferry.');
    await bed.press('Next');
    await bed.press('Generate Character');
    bed.fixture.destroy();
    expect(bed.asked(STREAM)[0].signal?.aborted).toBe(true);
  });

  for (const component of [SummonFromLoreDialog, SummonFromLoreModal]) {
    it(`${component.name} asks before it closes on pasted lore`, async () => {
      const bed = await open({}, component);
      expect(text(dialog()!.querySelector('h2'))).toBe('Summon From Lore');
      const asked = answerConfirmations(false);
      type(document.querySelector('textarea')!, 'Maud keeps the ferry.');
      await bed.press('Close');
      await bed.until(() => expect(asked).toHaveBeenCalledTimes(1));
      expect(bed.heard).toEqual([]);
      type(document.querySelector('textarea')!, ' ');
      await bed.press('Close');
      expect(bed.heard).toEqual([['closed', undefined]]);
    });
  }
});

describe('SummonFromLoreModal', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('hands over the one character summoned and closes', async () => {
    const bed = await open(MADE, SummonFromLoreModal);
    await bed.review();
    await bed.press('Import Character');
    await bed.until(() => expect(bed.heard).toEqual([['summoned', 'n1'], ['closed', undefined]]));
  });

  it('hands over nobody when none came, or more than one', async () => {
    const answer = { success: true, imported: 2, importedCharacterIds: [] as string[] };
    const bed = await open({ ...MADE, [IMPORT]: () => answer }, SummonFromLoreModal);
    await bed.review();
    await bed.press('Import Character');
    await bed.until(() => expect(bed.toasts()).toEqual(['The summoning came back empty-handed — do try again.']));
    answer.importedCharacterIds = ['n1', 'n2'];
    await bed.press('Import Another Character');
    await bed.review();
    await bed.press('Import Character');
    await bed.until(() =>
      expect(bed.toasts()).toContain('That conjuration produced more than one soul — repair to Aurora to sort them out.'),
    );
    expect(bed.heard).toEqual([]);
  });
});
