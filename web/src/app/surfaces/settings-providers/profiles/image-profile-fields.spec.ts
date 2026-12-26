import type { RouteAnswer } from '../../../testing/query-harness';
import { clearBody } from '../../../testing/dom';
import { button, field, mountSettings } from '../../settings/spec-harness';
import { choose, maybeField, words } from '../spec-kit';
import { ImageProfileFields } from './image-profile-fields';

const SCHEMA = {
  groups: [
    {
      title: 'Google Image Options',
      fields: [
        {
          key: 'aspectRatio', label: 'Default Aspect Ratio', type: 'enum', default: '1:1',
          enumValues: [{ value: '1:1', label: 'Square (1:1)' }, { value: '16:9', label: 'Landscape (16:9)' }],
        },
      ],
    },
  ],
};

describe('qt-image-profile-fields', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
  });

  async function open(answer: RouteAnswer, parameters: Record<string, unknown> = {}) {
    const origin = window.location.origin;
    const bed = await mountSettings(ImageProfileFields, {
      routes: { [`GET ${origin}/api/v1/image-profiles?action=options-schema&provider=GOOGLE&model=model-1`]: answer },
      inputs: { provider: 'GOOGLE', modelName: 'model-1', parameters, dangerousCompatible: false, availableModels: ['model-1'] },
    });
    const changes: unknown[] = [];
    bed.instance.parametersChanged.subscribe((next) => changes.push(next));
    return { ...bed, changes };
  }

  it('draws the plugin’s options over what is stored, and reports a change', async () => {
    const { until, changes } = await open({ optionsSchema: SCHEMA, loraSupport: null }, { aspectRatio: '16:9' });
    await until(() => expect(field<HTMLSelectElement>('Default Aspect Ratio').value).toBe('16:9'));
    choose('Default Aspect Ratio', '1:1');
    expect(changes).toEqual([{ aspectRatio: '1:1' }]);
  });

  it('shows no options for a plugin that declares none, and the adapters only where a model takes them', async () => {
    const { until } = await open({ optionsSchema: null, loraSupport: { maxLoras: 1, sourceKinds: ['url'] } });
    await until(() => expect(words()).toContain('LoRA Adapters (Optional)'));
    expect(document.querySelector('select')).toBeNull();
    clearBody();
    const none = await open({ optionsSchema: null, loraSupport: null });
    await none.until(() => expect(document.querySelectorAll('input')).toHaveLength(1));
    expect(words()).not.toContain('LoRA');
  });

  it('says so when the profile keeps adapters the model cannot be sent (#1128)', async () => {
    const loras = [{ source: 'https://example.test/ink-wash.safetensors' }];
    const { until } = await open({ optionsSchema: null, loraSupport: null }, { loras });
    await until(() => expect(words()).toContain('This profile keeps a LoRA adapter, but Quilltap has no means'));
    clearBody();
    const taken = await open({ optionsSchema: null, loraSupport: { maxLoras: 1, sourceKinds: ['url'] } }, { loras });
    await taken.until(() => expect(words()).toContain('LoRA Adapters (Optional)'));
    expect(words()).not.toContain('This profile keeps');
  });

  it('says so when the options cannot be read, and Retry asks again', async () => {
    let up = false;
    const { until } = await open(() => (up ? { optionsSchema: SCHEMA, loraSupport: null } : new Response('{"error":"boom"}', { status: 500 })));
    await until(() => expect(words()).toMatch(/The provider's bill of image options could not be fetched \(/));
    expect(maybeField('Default Aspect Ratio')).toBeNull();
    up = true;
    button('Retry').click();
    await until(() => expect(maybeField('Default Aspect Ratio')).not.toBeNull());
  });

  it('reports the uncensored box', async () => {
    const { instance } = await open({ optionsSchema: null, loraSupport: null });
    const said: boolean[] = [];
    instance.dangerousCompatibleChanged.subscribe((on) => said.push(on));
    field('Uncensored-compatible (suitable for dangerous/sensitive content routing)').click();
    expect(said).toEqual([true]);
  });
});
