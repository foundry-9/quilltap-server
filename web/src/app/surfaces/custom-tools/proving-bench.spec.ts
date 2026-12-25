/** The proving bench. The counterpart of the bench's part of `workbench-editing-fixes`, `workbench-llm`, `workbench-inventory` and `workbench-research-file`. */

import type { BenchRoll } from '@/lib/ui/custom-tools/bench';

import { clearBody } from '../../testing/dom';
import { jsonResponse, type RouteAnswer } from '../../testing/query-harness';
import { ProvingBench } from './proving-bench';
import { named, openSection, press, spell, tool, type, words } from './testing';

const PREVIEW = 'POST /api/v1/custom-tools?action=preview';
const AUDIT = 'POST /api/v1/custom-tools?action=audit';

const roll = (more: Partial<BenchRoll> = {}) => ({
  tool: 'vigour', params: {}, rollForm: 'range', raw: 0.3, value: 30, state: 'partial', outcomeIndex: 1, message: 'Middling.', diceBreakdown: '', visibility: 'public',
  draw: { form: 'range', unit: 0.3 }, rollSpan: { min: 0, max: 1 }, valueSpan: { min: 0, max: 1 }, ...more,
});

const open = async (definition = tool(), routes: Record<string, RouteAnswer> = {}) => {
  const bench = await openSection(ProvingBench, definition, { [PREVIEW]: roll(), ...routes });
  const sent = (action: string) => bench.requests.filter((request) => request.url.endsWith(action)).map((request) => request.body as Record<string, unknown>);
  return { ...bench, sent };
};
const SHEET = 'Hand-typed fact sheet (JSON object)';
const STATE = 'Mock merged state (JSON object)';

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a roll', () => {
  it('is dealt from the draft, the values, the sheet, the state and the bag', async () => {
    const { sent, until, redraw } = await open(tool({ parameters: { bonus: { type: 'number', default: 2 }, luck: { type: 'number', default: { $state: 'luck', fallback: 1 } } } }));
    // A default drawn from state is the server's to read.
    expect(document.querySelector('#bench-luck')).toBeNull();
    const bonus = document.querySelector<HTMLInputElement>('#bench-bonus')!;
    expect(bonus.value).toBe('2');
    await spell(bonus, '1.5', redraw);
    expect(bonus.value).toBe('1.5');
    named('Roll privately').click();
    type(named(SHEET), '{"hp": 9}');
    type(named(STATE), '{"luck": 4}');
    press('add object');
    await redraw();
    type(named('Mock object reference'), 'Excalibur');
    type(named('Mock equipped count'), '2');
    await redraw();
    press('Roll');
    await until(() => expect(words()).toContain('raw 0.3 → value 30 · matched row 2 (partial)'));
    expect(sent('preview')).toEqual([
      {
        definition: expect.objectContaining({ name: 'vigour' }),
        params: { bonus: 1.5 },
        private: true,
        metadata: { hp: 9 },
        state: { luck: 4 },
        inventory: [{ ref: 'Excalibur', state: 'equipped', count: 2 }],
      },
    ]);
  });

  it('labels every roll but the newest as an earlier one, and dims none', async () => {
    const { until } = await open();
    const bubbles = () => [...document.querySelectorAll('.qt-pascal-result')];
    press('Roll');
    await until(() => expect(bubbles()).toHaveLength(1));
    expect(bubbles()[0].textContent).not.toContain('An earlier roll');
    press('Roll');
    await until(() => expect(bubbles()).toHaveLength(2));
    expect(bubbles().map((bubble) => bubble.textContent!.includes('An earlier roll'))).toEqual([false, true]);
    for (const bubble of bubbles()) expect(bubble.className).not.toContain('opacity');
  });

  it('leaves the fields open while it is out, and is asked for once', async () => {
    let answer = (_: unknown) => {};
    const { sent, until, redraw } = await open(tool({ parameters: { bonus: { type: 'number', default: 2 } } }), {
      [PREVIEW]: () => new Promise((resolve) => (answer = resolve)),
    });
    press('Roll');
    await vi.waitFor(() => expect(words()).toContain('Rolling…'));
    const bonus = document.querySelector<HTMLInputElement>('#bench-bonus')!;
    expect(bonus.disabled).toBe(false);
    type(bonus, '7');
    press('Rolling…');
    answer(roll());
    await until(() => expect(words()).toContain('Middling.'));
    await redraw();
    expect(bonus.value).toBe('7');
    expect(sent('preview')).toHaveLength(1);
  });

  it('keeps the row it landed on when the rows change after it (#322)', async () => {
    const { store, until, redraw } = await open();
    press('Roll');
    await until(() => expect(words()).toContain('matched row 2'));
    store.change((draft) => ({ ...draft, outcomes: draft.outcomes.slice(1) }));
    await redraw();
    expect(words()).toContain('matched row 2');
    expect(words()).not.toContain('matched the catch-all');
  });

  it('says plainly that the house is locked, and otherwise what the server said', async () => {
    let refusal = jsonResponse({ error: 'Locked', unlockUrl: '/unlock' }, 423);
    const { until } = await open(tool(), { [PREVIEW]: () => refusal });
    press('Roll');
    await until(() => expect(words()).toContain('Quilltap is locked, so Pascal has done nothing.'));
    refusal = jsonResponse({ error: 'The table is bare.' }, 400);
    press('Roll');
    await until(() => expect(words()).toContain('The table is bare.'));
    expect(words()).not.toContain('Quilltap is locked');
  });

  it('says what each effect would have done, and what the chair’s wardrobe holds', async () => {
    const effects = [
      { index: 0, target: { raw: 'state.count' }, value: 3 },
      { index: 1, inventory: { action: 'pick_up', items: ['bow'], equip: false } },
      { index: 2, wardrobe: { action: 'wear', items: ['Cloak', 'Crown'], mode: 'add_to_slot', slot: 'top' } },
      { index: 3, log: 'Rolled.' },
      { index: 4, file: { store: 'project', folder: 'Answers', title: 'A title', content: 'x' } },
      { index: 5, skipped: 'nothing to do' },
    ] as unknown as BenchRoll['effects'];
    const wardrobeResolution = [
      {
        index: 2,
        items: [
          { ref: 'Cloak', found: { id: 'cloak', title: 'Cloak of Night', types: ['top'], origin: { scope: 'general', id: null, name: 'Quilltap General' }, imageFileId: null } },
          { ref: 'Crown', found: null, reason: 'not_found', message: 'x' },
        ],
      },
    ] as BenchRoll['wardrobeResolution'];
    const { store, sent, until } = await open(tool(), { [PREVIEW]: roll({ effects, wardrobeResolution, visibility: 'whisper', metadataTested: { hp: 9 } }) });
    await until(() => expect(store.destinations()).toBeTruthy());
    store.chooseVantage({ kind: 'character', characterId: 'c1' });
    await until(() => expect(named<HTMLSelectElement>('Character whose fact sheet to use').value).toBe('c1'));
    press('Roll');
    await until(() => expect(words()).toContain('→ state.count = 3 (would write)'));
    const said = words();
    expect(sent('preview')[0].metadata).toEqual({ characterId: 'c1' });
    for (const line of [
      'whispered',
      '· sheet: hp=9',
      '→ inventory: pick up “bow” (unequipped) (would attempt)',
      '→ wardrobe: wear “Crown” (add to slot top) — not in Cosima’s reach (would skip)',
      '→ log: "Rolled." (would write)',
      '→ file into the project / Answers: "A title" (would file)',
      '· effect 6 skipped: nothing to do',
      'The bench computes effects; it never applies them.',
    ]) {
      expect(said).toContain(line);
    }
    expect(said).toMatch(/→ wardrobe: wear Cloak of Night \(.+\) \(add to slot top\) \(would apply\)/);
  });
});

describe('the fact sheet', () => {
  it('keeps what was typed when the mode is changed and changed back (#317)', async () => {
    const { redraw } = await open();
    type(named(SHEET), '{"hp": 9}');
    press('Hand-typed sheet');
    await redraw();
    expect(named(SHEET).value).toBe('{"hp": 9}');
    press('Pick a character');
    await redraw();
    press('Hand-typed sheet');
    await redraw();
    expect(named(SHEET).value).toBe('{"hp": 9}');
  });

  it('is not pushed aside by a character the editor opens on late', async () => {
    let answer = (_: unknown) => {};
    const { store, until, redraw } = await open(tool(), { 'GET /api/v1/custom-tools?action=destinations': () => new Promise((resolve) => (answer = resolve)) });
    store.keptIn.set('vault');
    type(named(SHEET), '{"hp": 9}');
    answer({ general: null, projects: [], groups: [], other: [], characters: [{ characterId: 'c1', characterName: 'Cosima', mountPointId: 'vault', mountName: 'V', existingToolNames: [] }] });
    await until(() => expect(store.vantage()).toEqual({ kind: 'character', characterId: 'c1' }));
    await redraw();
    expect(named(SHEET).value).toBe('{"hp": 9}');
  });

  it('shuts the bench while it will not read, or a mock object’s metadata will not', async () => {
    const { redraw } = await open();
    type(named(SHEET), '[1]');
    await redraw();
    expect(words()).toContain('The fact sheet must be a single JSON object.');
    expect(named<HTMLButtonElement>('Roll').disabled).toBe(true);
    type(named(SHEET), '{}');
    press('add object');
    await redraw();
    type(named('Mock object metadata (JSON object)'), '{"a": {}}');
    await redraw();
    expect(words()).toContain('A mock object: metadata "a" must be a number, text, true/false, or a list of them');
    expect(named<HTMLButtonElement>('Deal ten thousand hands').disabled).toBe(true);
    press('Remove this mock object');
    await redraw();
    expect(named<HTMLButtonElement>('Roll').disabled).toBe(false);
  });

  it('runs its clock only while it holds progressions (#320)', async () => {
    const intervals = vi.spyOn(globalThis, 'setInterval');
    const { redraw } = await open();
    const secondly = () => intervals.mock.calls.filter(([, every]) => every === 1000).length;
    type(named(SHEET), '{"hp": 1}');
    await redraw();
    expect(secondly()).toBe(0);
    type(named(SHEET), '{"progressions": []}');
    await redraw();
    expect(secondly()).toBe(1);
  });

  it('says whether it would be offered the tool, as it is typed', async () => {
    const { redraw } = await open(tool({ availableWhen: [{ metadata: { hp: { gte: 5 } } }, { metadata: { rank: { eq: 'captain' } } }] }));
    expect(words()).toContain('✕ This sheet would never be offered the tool — it passes no line of the “only show if” tests.');
    type(named(SHEET), '{"rank": "captain"}');
    await redraw();
    expect(words()).toContain('✓ This sheet would be offered the tool — passed on line 2.');
    press('Pick a character');
    await redraw();
    expect(words()).toContain('This tool is gated. Roll once to learn whether this character would be offered it.');
  });
});

describe('the oracle', () => {
  const CONSULTS = tool({ llm: { prompt: 'Well?', errorMessage: 'Silence.' } });

  it('is scripted, silent or asked, and keeps the script when it is changed', async () => {
    const { sent, until, redraw } = await open(CONSULTS);
    press('Roll');
    await until(() => expect(sent('preview')).toHaveLength(1));
    type(named('Scripted oracle answer'), 'YES');
    await until(() => press('Roll'));
    await until(() => expect(sent('preview')).toHaveLength(2));
    press('Ask it live');
    await redraw();
    expect(words()).toContain('Each roll pays for one real consult through the cheap-model machinery. The audit never goes live');
    await until(() => press('Roll'));
    await until(() => expect(sent('preview')).toHaveLength(3));
    press('Scripted answer');
    await redraw();
    expect(named('Scripted oracle answer').value).toBe('YES');
    expect(sent('preview').map((body) => body.llm)).toEqual([{ fail: true }, { output: 'YES' }, { live: true }]);
  });

  it('says what the consult came to', async () => {
    let answer = roll({ llm: { ok: true, output: 'Yes.', prompt: 'Well?', research: { reach: 'chat', toolsExecuted: 1 } } });
    const { until } = await open(CONSULTS, { [PREVIEW]: () => answer });
    press('Roll');
    await until(() => expect(words()).toContain('consult answered · researched in this chat’s stores, 1 tool call: "Yes."'));
    answer = roll({ llmSkipped: true });
    press('Roll');
    await until(() => expect(words()).toContain('consult not posed: nothing in this outcome reads its answer'));
  });
});

describe('the audit', () => {
  it('says where ten thousand hands fell, against the rows they were dealt from', async () => {
    const outcomes = [{ index: 0, hits: 0, share: 0 }, { index: 1, hits: 3, share: 0.0003 }, { index: 2, hits: 9997, share: 0.9997 }];
    const { store, until, redraw } = await open(tool(), { [AUDIT]: { runs: 10000, outcomes, valueMin: 0, valueMax: 1, valueMean: 0.5 } });
    press('Deal ten thousand hands');
    await until(() => expect(words()).toContain('10,000 draws · values 0–1 · mean 0.5'));
    expect(words()).toContain('row 1 (success)0.0%');
    expect(words()).toContain('otherwise (failure)100.0%');
    expect(words()).toContain('This outcome never fired in 10,000 draws');
    const bars = [...document.querySelectorAll<HTMLElement>('.qt-progress-fill')];
    expect(bars.map((bar) => bar.style.width)).toEqual(['0%', '1%', '99.97%']);
    expect(bars[1].style.getPropertyValue('--qt-progress-indicator')).toBe('var(--qt-alert-warning-border)');
    store.change((draft) => ({ ...draft, outcomes: draft.outcomes.slice(1) }));
    await redraw();
    expect(words()).toContain('row 1 (success)');
  });
});

it('shows the file as it would be saved', async () => {
  const { store, redraw } = await open();
  store.patch({ description: 'Another word for it.' });
  await redraw();
  expect(document.querySelector('pre')!.textContent).toContain('"description": "Another word for it."');
});
