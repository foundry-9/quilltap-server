import type { RouteAnswer } from '../../../testing/query-harness';
import { clearBody } from '../../../testing/dom';
import { button, field, hasButton, mountSettings, type } from '../../settings/spec-harness';
import { sent, words } from '../spec-kit';
import { LoraListEditor } from './lora-list-editor';

const LOOKUP = 'POST /api/v1/image-profiles?action=lora-metadata';
const SUPPORT = { maxLoras: 2, sourceKinds: ['url', 'hf-repo'], scale: { min: 0, max: 2, step: 0.05, default: 1 } };
const FACTS = {
  repoId: 'acme/brass-lamps', url: 'https://huggingface.co/acme/brass-lamps', baseModels: ['acme/base-1'], isLora: true, isAdapter: true, pipelineTag: 'text-to-image',
  weightFiles: ['lamps.safetensors'], gated: false, likes: 12, downloads: 3400, triggerPhrase: 'in brass',
};

describe('qt-lora-list-editor', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
  });

  async function open(loras: object[], { support = SUPPORT, hfToken, routes = {} }: { support?: object; hfToken?: string; routes?: Record<string, RouteAnswer> } = {}) {
    const bed = await mountSettings(LoraListEditor, { routes, inputs: { support, loras, hfToken } });
    const changes: unknown[] = [];
    bed.instance.lorasChanged.subscribe((next) => changes.push(next));
    return { ...bed, changes };
  }

  it('says there are none, and adds one at the default strength', async () => {
    const { changes } = await open([]);
    expect(words()).toContain('No adapters attached');
    expect(words()).toContain('This model accepts up to 2 adapters');
    expect(words()).toContain('0 of 2');
    button('Add LoRA').click();
    expect(changes).toEqual([[{ source: '', scale: 1 }]]);
  });

  it('keeps a row beyond the limit, flagged, and adds no more', async () => {
    await open([{ source: 'a/b', scale: 1 }, { source: 'c/d', scale: 1 }, { source: 'e/f', scale: 1 }]);
    expect(words().match(/Beyond this model's limit of 2/g)).toHaveLength(1);
    expect(button('Add LoRA').disabled).toBe(true);
    expect(words()).toContain('3 of 2');
  });

  it('flags a source of a kind the model does not take, and counts it against no limit', async () => {
    const support = { maxLoras: 1, sourceKinds: ['url'], scale: { min: 0.1, max: 4, default: 1 } };
    await open([{ source: 'inkwell/wash-style', scale: 0 }, { source: 'https://weights.test/lamps.safetensors', scale: 1 }], { support });
    expect(words().match(/no use for a source of this kind/g)).toHaveLength(1);
    expect(words()).not.toContain("Beyond this model's limit");
    expect(document.querySelector<HTMLInputElement>('#lora-source-0')!.placeholder).toBe('https://…/weights.safetensors');
    // The strength shown is the one that would be sent.
    expect(words()).toContain('Strength — 0.10');
    expect(words()).toContain('1 of 1');
    expect(button('Add LoRA').disabled).toBe(true);
  });

  it('takes another adapter when every row is of a kind the model does not take', async () => {
    const support = { maxLoras: 2, sourceKinds: ['url'], scale: { min: 1, max: 1, default: 1 } };
    const page = 'https://huggingface.co/inkwell/wash-style';
    const { changes } = await open([{ source: 'inkwell/wash-style' }, { source: page }], { support });
    expect(words().match(/no use for a source of this kind/g)).toHaveLength(2);
    expect(words()).toContain('the download link with /resolve/ in it');
    expect(words()).toContain('0 of 2');
    // One value is no range to choose from.
    expect(words()).not.toContain('Strength —');
    expect(words()).toContain("Strength is not Quilltap's to set for this model");
    button('Add LoRA').click();
    expect(changes).toEqual([[{ source: 'inkwell/wash-style' }, { source: page }, { source: '', scale: 1 }]]);
  });

  it('writes a row’s source, strength and trigger phrase, and takes a row away', async () => {
    const { changes } = await open([{ source: 'a/b', scale: 1 }, { source: 'c/d', scale: 0.5, triggerPhrase: 'hush' }]);
    expect(words()).toContain('Strength — 0.50');
    expect(words()).toContain("0 to 2; this model's own default is 1.");
    type(document.querySelector<HTMLInputElement>('#lora-source-1')!, 'c/e');
    type(document.querySelector<HTMLInputElement>('#lora-scale-0')!, '1.5');
    type(document.querySelector<HTMLInputElement>('#lora-trigger-1')!, '');
    [...document.querySelectorAll('button')].filter((one) => one.textContent?.trim() === 'Remove')[0]!.click();
    expect(changes).toEqual([
      [{ source: 'a/b', scale: 1 }, { source: 'c/e', scale: 0.5, triggerPhrase: 'hush' }],
      [{ source: 'a/b', scale: 1.5 }, { source: 'c/d', scale: 0.5, triggerPhrase: 'hush' }],
      [{ source: 'a/b', scale: 1 }, { source: 'c/d', scale: 0.5, triggerPhrase: undefined }],
      [{ source: 'c/d', scale: 0.5, triggerPhrase: 'hush' }],
    ]);
  });

  it('asks HuggingFace about a repository, offers its trigger phrase, and forgets the answer when the source changes', async () => {
    const { until, requests, changes } = await open([{ source: 'acme/brass-lamps', scale: 1 }], { hfToken: 'obviously-not-a-token', routes: { [LOOKUP]: { ok: true, facts: FACTS } } });
    button('Query').click();
    await until(() => expect(words()).toContain('HuggingFace says'));
    // The token travels in the body, never in the address.
    expect(sent(requests, LOOKUP)).toEqual([{ source: 'acme/brass-lamps', hfToken: 'obviously-not-a-token' }]);
    expect(words()).toContain('acme/base-1');
    expect(words()).toContain('12 likes · 3,400 downloads');
    button('Use it').click();
    expect(changes).toEqual([[{ source: 'acme/brass-lamps', scale: 1, triggerPhrase: 'in brass' }]]);
    type(field<HTMLInputElement>('Source'), 'acme/other');
    await until(() => expect(words()).not.toContain('HuggingFace says'));
  });

  it('only a HuggingFace repository can be looked up', async () => {
    await open([{ source: 'https://weights.test/lamps.safetensors', scale: 1 }]);
    expect(button('Query').disabled).toBe(true);
    expect(button('Query').title).toContain('Only a HuggingFace owner/model-name');
  });

  it('reports a lookup that never arrived in the same panel', async () => {
    const { until } = await open([{ source: 'acme/brass-lamps', scale: 1 }], { routes: { [LOOKUP]: () => new Response('{}', { status: 502 }) } });
    button('Query').click();
    await until(() => expect(button('Query').disabled).toBe(false));
    expect(hasButton('Use it')).toBe(false);
    expect(words()).toMatch(/HuggingFace(?! says)/);
  });

  it('says a gated repository needs somewhere to put a token', async () => {
    const { until } = await open([{ source: 'acme/brass-lamps', scale: 1 }], { routes: { [LOOKUP]: { ok: true, facts: { ...FACTS, gated: 'manual', weightFiles: ['a.safetensors', 'b.safetensors'] } } } });
    button('Query').click();
    await until(() => expect(words()).toContain('This repository is gated (manual)'));
    expect(words()).toContain('The selected model has nowhere to put one');
    expect(words()).toContain('more than one, so a bare owner/name leaves the choice to your provider');
  });
});
