import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { queryKeys } from '@/lib/query/keys';

import { configureQueryTestBed, createTestQueryClient, inContext, jsonResponse, routedFetch } from '../../testing/query-harness';
import { injectCharacterAutosave, type AutosaveFieldState } from './character-autosave';
import { heldValue, markdownBinding, textBinding } from './field-bindings';

const settled: AutosaveFieldState = { hasDraft: false, draft: undefined, failed: false, invalid: null };
const drafted = (draft: unknown): AutosaveFieldState => ({ ...settled, hasDraft: true, draft });

describe('heldValue', () => {
  it('holds the last draft until the stored value moves', () => {
    const state = signal(settled);
    const stored = signal('old');
    const shown = heldValue(state, stored);
    expect(shown()).toBe('old');
    state.set(drafted('new'));
    expect(shown()).toBe('new');
    // The save resolved and its draft is gone; the row has not reached the page yet.
    state.set({ ...settled });
    expect(shown()).toBe('new');
    stored.set('new');
    expect(shown()).toBe('new');
    // Someone else wrote it.
    stored.set('elsewhere');
    expect(shown()).toBe('elsewhere');
  });

  it('shows the stored value when there was never a draft', () => {
    const stored = signal({ subject: 'she' });
    const shown = heldValue(() => settled, stored);
    stored.set({ subject: 'they' });
    expect(shown()).toEqual({ subject: 'they' });
  });

  it('does not hold a draft that was typed back to what is stored', () => {
    const state = signal(settled);
    const discarded = signal(0);
    const shown = heldValue(state, () => 'Ada', discarded);
    state.set(drafted('Adam'));
    expect(shown()).toBe('Adam');
    discarded.set(1);
    state.set({ ...settled });
    expect(shown()).toBe('Ada');
  });
});

describe('undoing an edit around its save', () => {
  const ID = 'c1';
  const PUT_URL = `/api/v1/characters/${ID}`;

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  /** The real save model and engine, over PUTs held until `land` or `refuse`. */
  function setup() {
    const held: ((answer: Response) => void)[] = [];
    const { fetchImpl, requests } = routedFetch({
      [`PUT ${PUT_URL}`]: () => new Promise<Response>((resolve) => held.push(resolve)),
    });
    vi.stubGlobal('fetch', fetchImpl);
    const client = createTestQueryClient();
    configureQueryTestBed(client);
    const key = queryKeys.characters.detail(ID);
    client.setQueryDefaults(key, { gcTime: Infinity });
    client.setQueryData(key, { character: { id: ID, title: 'the rival', personality: 'Calm' } });
    const autosave = inContext(() => injectCharacterAutosave(() => ID));
    const cached = () => client.getQueryData<{ character: { title: string; personality: string } }>(key)!.character;
    // What the page last drew; it follows the cache only when `draw` is called.
    const row = signal(cached());
    const answer = (status: number): void => held.shift()!(jsonResponse({}, status));
    return {
      autosave,
      cached,
      row,
      draw: () => row.set(cached()),
      land: () => answer(200),
      refuse: () => answer(500),
      sent: () => requests.map((request) => request.body),
    };
  }

  it('sends the old prose after the save it undoes, and shows it throughout', async () => {
    const { autosave, cached, row, draw, land, sent } = setup();
    const field = markdownBinding(autosave, 'personality', () => row().personality, signal(0));
    field.focus!();
    field.change('Calm, mostly');
    const saving = autosave.flush();
    await vi.waitFor(() => expect(sent()).toHaveLength(1));

    field.change('Calm');
    expect(field.value()).toBe('Calm');
    land();
    await saving;
    draw();
    expect(cached().personality).toBe('Calm, mostly');
    expect(field.value()).toBe('Calm');

    // The idle delay sends it; nobody has to leave the field.
    await vi.waitFor(() => expect(sent()).toEqual([{ personality: 'Calm, mostly' }, { personality: 'Calm' }]));
    land();
    await vi.waitFor(() => expect(autosave.status()).toEqual({ state: 'saved' }));
    draw();
    expect(cached().personality).toBe('Calm');
    expect(field.value()).toBe('Calm');
  });

  it('sends the old short text when the field is left before the first save lands', async () => {
    const { autosave, cached, row, draw, land, sent } = setup();
    const field = textBinding(autosave, 'title', () => row().title);
    field.change('the ally');
    void autosave.flush();
    await vi.waitFor(() => expect(sent()).toHaveLength(1));

    field.change('the rival');
    field.commit!();
    land();
    await vi.waitFor(() => expect(sent()).toEqual([{ title: 'the ally' }, { title: 'the rival' }]));
    land();
    await vi.waitFor(() => expect(autosave.status()).toEqual({ state: 'saved' }));
    draw();
    expect(cached().title).toBe('the rival');
    expect(field.value()).toBe('the rival');
  });

  it('keeps what is typed after an undo, whatever the keystroke count', async () => {
    const { autosave, row, draw, land, sent } = setup();
    const field = textBinding(autosave, 'title', () => row().title);
    field.change('the ally');
    const saving = autosave.flush();
    await vi.waitFor(() => expect(sent()).toHaveLength(1));
    field.change('the rival');
    field.change('the stranger');
    land();
    await saving;
    draw();
    expect(field.value()).toBe('the stranger');
    void autosave.flush();
    await vi.waitFor(() => expect(sent()).toEqual([{ title: 'the ally' }, { title: 'the stranger' }]));
    land();
  });

  it('sends the old text when the save has landed but its row is not drawn yet', async () => {
    const { autosave, row, draw, land, sent } = setup();
    const field = textBinding(autosave, 'title', () => row().title);
    field.change('the ally');
    expect(field.value()).toBe('the ally');
    const saving = autosave.flush();
    await vi.waitFor(() => expect(sent()).toHaveLength(1));
    land();
    await saving;
    expect(field.value()).toBe('the ally');

    field.change('the rival');
    draw();
    expect(field.value()).toBe('the rival');
    void autosave.flush();
    await vi.waitFor(() => expect(sent()).toEqual([{ title: 'the ally' }, { title: 'the rival' }]));
    land();
  });

  it('sends the old text when more was typed during the save and its row is not drawn yet', async () => {
    const { autosave, cached, row, draw, land, sent } = setup();
    const field = textBinding(autosave, 'title', () => row().title);
    field.change('the ally');
    const saving = autosave.flush();
    await vi.waitFor(() => expect(sent()).toHaveLength(1));
    field.change('the stranger');
    land();
    await saving;

    field.change('the rival');
    draw();
    expect(field.value()).toBe('the rival');
    void autosave.flush();
    await vi.waitFor(() => expect(sent()).toEqual([{ title: 'the ally' }, { title: 'the rival' }]));
    land();
    await vi.waitFor(() => expect(autosave.status()).toEqual({ state: 'saved' }));
    draw();
    expect(cached().title).toBe('the rival');
    expect(field.value()).toBe('the rival');
  });

  it('sends a return to the first of two saves when only the second is not drawn yet', async () => {
    const { autosave, row, draw, land, sent } = setup();
    const field = textBinding(autosave, 'title', () => row().title);
    field.change('the ally');
    const saving = autosave.flush();
    await vi.waitFor(() => expect(sent()).toHaveLength(1));
    field.change('the stranger');
    void autosave.flush();
    land();
    await vi.waitFor(() => expect(sent()).toHaveLength(2));
    draw();
    // The page reads the field as it draws the row.
    expect(field.value()).toBe('the stranger');
    land();
    await saving;

    field.change('the ally');
    void autosave.flush();
    await vi.waitFor(() => expect(sent()).toEqual([{ title: 'the ally' }, { title: 'the stranger' }, { title: 'the ally' }]));
    land();
  });

  it('sends nothing for a return to the saved text once its row is drawn', async () => {
    const { autosave, row, draw, land, sent } = setup();
    const field = textBinding(autosave, 'title', () => row().title);
    field.change('the ally');
    const saving = autosave.flush();
    await vi.waitFor(() => expect(sent()).toHaveLength(1));
    field.change('the stranger');
    land();
    await saving;
    draw();

    field.change('the ally');
    expect(autosave.status()).toEqual({ state: 'saved' });
    expect(field.value()).toBe('the ally');
    await autosave.flush();
    expect(sent()).toEqual([{ title: 'the ally' }]);
  });

  it('keeps the old text to be sent again when the save it undoes fails', async () => {
    const { autosave, row, refuse, land, sent } = setup();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const field = textBinding(autosave, 'title', () => row().title);
    field.change('the ally');
    const saving = autosave.flush();
    await vi.waitFor(() => expect(sent()).toHaveLength(1));
    field.change('the rival');
    refuse();
    await saving;
    expect(field.value()).toBe('the rival');
    void autosave.engine.retry();
    await vi.waitFor(() => expect(sent()).toEqual([{ title: 'the ally' }, { title: 'the rival' }]));
    land();
    await vi.waitFor(() => expect(autosave.status()).toEqual({ state: 'saved' }));
  });

  it('sends nothing for an undo with no save in flight', async () => {
    const { autosave, row, sent } = setup();
    const field = textBinding(autosave, 'title', () => row().title);
    field.change('the ally');
    field.change('the rival');
    expect(autosave.status()).toEqual({ state: 'saved' });
    expect(field.value()).toBe('the rival');
    field.commit!();
    await autosave.flush();
    expect(sent()).toEqual([]);
  });
});
