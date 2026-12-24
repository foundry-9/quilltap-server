import type { RouteAnswer } from '../../../testing/query-harness';
import { clearBody, pressKey, pressMouse } from '../../../testing/dom';
import { DialogService } from '../../../ui/dialog.service';
import { button, field, hasButton, mountSettings, type } from '../../settings/spec-harness';
import { dialog, maybeField, words } from '../spec-kit';
import { ModelManagerModal } from './model-manager-modal';

const STATE = '/api/v1/models?action=server-state';
const SHELF = { id: 'a/shelf', status: 'unloaded', canRemove: true };

describe('qt-model-manager-modal', () => {
  const confirm = vi.fn();
  beforeEach(() => void confirm.mockReset().mockResolvedValue(true));
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function open(models: object[], { state = {}, routes = {}, inputs = {} }: { state?: object; routes?: Record<string, RouteAnswer>; inputs?: object } = {}) {
    const bed = await mountSettings(ModelManagerModal, {
      routes: { [`POST ${STATE}`]: { provider: 'LLAMA_CPP', manageable: true, maxLoaded: 4, autoload: true, models, ...state }, ...routes },
      providers: [{ provide: DialogService, useValue: { confirm } }],
      inputs: { provider: 'LLAMA_CPP', providerName: 'llama.cpp', baseUrl: 'http://localhost:9931', apiKeyId: null, ...inputs },
    });
    await bed.until(() => expect(words()).not.toMatch(/^\s*$/));
    const actions = () =>
      bed.requests.filter((one) => one.method === 'POST' && one.url !== STATE && one.url.startsWith('/api/v1/models')).map((one) => ({ action: one.url.split('action=')[1], body: one.body }));
    return { ...bed, actions };
  }
  const named = (name: string) => [...document.querySelectorAll('button')].filter((one) => one.textContent?.trim() === name);

  it('asks for the state of the server the profile names', async () => {
    const { requests, until } = await open([], { inputs: { apiKeyId: 'k1' } });
    await until(() => expect(words()).toContain('The shelves are bare'));
    expect(requests.find((one) => one.url === STATE)?.body).toEqual({ provider: 'LLAMA_CPP', baseUrl: 'http://localhost:9931', apiKeyId: 'k1' });
  });

  it('says why a single-model server has nothing to manage, and offers no levers', async () => {
    const { until } = await open([], { state: { manageable: false, reason: 'This llama-server was started with one model.' } });
    await until(() => expect(words()).toContain('This llama-server was started with one model.'));
    expect(maybeField('Send for a model')).toBeNull();
  });

  it('offers each model the actions its status allows', async () => {
    const { until } = await open(
      [
        { ...SHELF, contextLength: 32768 },
        { id: 'a/memory', status: 'loaded', canRemove: true, sizeBytes: 285018624 },
        { id: 'a/paused', status: 'incomplete', canRemove: true },
        { id: 'a/preset', status: 'unloaded', canRemove: false },
      ],
      { inputs: { currentModel: 'a/memory' } },
    );
    await until(() => expect(named('Load')).toHaveLength(2));
    expect(named('Unload')).toHaveLength(1);
    expect(named('Resume')).toHaveLength(1);
    // The preset model cannot be deleted.
    expect(named('Delete')).toHaveLength(3);
    expect(words()).toContain('This profile');
    expect(words()).toContain('32,768 tokens of context');
    expect(words()).toContain('1 in memory of the 4');
  });

  it('loads a model on request', async () => {
    const { until, actions } = await open([SHELF], { routes: { 'POST /api/v1/models?action=load': { success: true } } });
    await until(() => button('Load'));
    button('Load').click();
    await until(() =>
      expect(actions()).toEqual([
        { action: 'load', body: { provider: 'LLAMA_CPP', baseUrl: 'http://localhost:9931', apiKeyId: null, model: 'a/shelf' } },
      ]),
    );
  });

  it('sends for a model by name and clears the field', async () => {
    const { until, actions } = await open([], { routes: { 'POST /api/v1/models?action=download': { success: true } } });
    await until(() => expect(maybeField('Send for a model')).not.toBeNull());
    type(field<HTMLInputElement>('Send for a model'), ' ggml-org/gemma-3-270m-GGUF ');
    await until(() => expect(button('Fetch It').disabled).toBe(false));
    button('Fetch It').click();
    await until(() => expect(actions()[0]).toMatchObject({ action: 'download', body: { model: 'ggml-org/gemma-3-270m-GGUF' } }));
    await until(() => expect(field<HTMLInputElement>('Send for a model').value).toBe(''));
  });

  it('asks before a half-typed name is thrown away', async () => {
    const { until, instance } = await open([]);
    const closed = vi.fn();
    instance.closed.subscribe(closed);
    await until(() => expect(maybeField('Send for a model')).not.toBeNull());
    const overlay = () => document.querySelector<HTMLElement>('.qt-dialog-overlay')!;
    type(field<HTMLInputElement>('Send for a model'), 'ggml-org/gem');
    pressMouse(overlay());
    expect(closed).not.toHaveBeenCalled();
    pressKey('Escape', dialog()!);
    await until(() => expect(closed).toHaveBeenCalledTimes(1));
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ confirmLabel: 'Discard changes' }));
  });

  it('shows a meter for a model that is arriving, and lets it be paused', async () => {
    const { until, actions } = await open(
      [{ id: 'a/arriving', status: 'downloading', canRemove: true, download: { doneBytes: 73 * 1024 * 1024, totalBytes: 292 * 1024 * 1024 } }],
      { routes: { 'POST /api/v1/models?action=unload': { success: true } } },
    );
    await until(() => expect(document.querySelector('[role="progressbar"]')).not.toBeNull());
    const meter = document.querySelector('[role="progressbar"]')!;
    expect(meter.getAttribute('aria-label')).toBe('Download of a/arriving');
    expect(meter.getAttribute('aria-valuenow')).toBe('25');
    expect(words()).toContain('(25%)');
    expect(hasButton('Delete')).toBe(false);
    button('Pause').click();
    await until(() => expect(actions()[0]?.action).toBe('unload'));
  });

  it('deletes only after the person confirms', async () => {
    confirm.mockResolvedValueOnce(false);
    const { until, actions } = await open([SHELF], { routes: { 'POST /api/v1/models?action=remove': { success: true } } });
    await until(() => button('Delete'));
    button('Delete').click();
    await until(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(actions()).toHaveLength(0);
    button('Delete').click();
    await until(() => expect(actions()[0]).toMatchObject({ action: 'remove', body: { model: 'a/shelf' } }));
  });

  it('shows the server’s own words when it refuses', async () => {
    const refusal = 'llama.cpp API error: 400 model is already running';
    const { until } = await open([SHELF], {
      routes: { 'POST /api/v1/models?action=load': () => new Response(JSON.stringify({ error: refusal }), { status: 400 }) },
    });
    await until(() => button('Load'));
    button('Load').click();
    await until(() => expect(words()).toContain(refusal));
  });

  it('hands a chosen model back to the profile', async () => {
    const { until, instance } = await open([SHELF]);
    const used = vi.fn();
    instance.modelUsed.subscribe(used);
    await until(() => button('Use in Profile'));
    button('Use in Profile').click();
    expect(used).toHaveBeenCalledWith('a/shelf');
  });
});
