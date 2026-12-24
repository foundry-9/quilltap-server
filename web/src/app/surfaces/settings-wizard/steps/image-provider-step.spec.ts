import { clearBody, settle } from '../../../testing/dom';
import { jsonResponse } from '../../../testing/query-harness';
import { mountWizard, PICTORIAL } from '../spec-kit';
import { ImageProviderStep } from './image-provider-step';

describe('ImageProviderStep', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
  });

  it('takes a provider and a model, asked for with the stored key', async () => {
    const { element, press, choose, until, sent, wizard } = mountWizard(ImageProviderStep, {
      routes: { 'POST /api/v1/models': { models: ['easel-1', 'easel-2'] } },
      state: {
        selectedProviders: ['WIDGETWORKS', 'PICTORIAL'],
        apiKeys: { PICTORIAL: { label: '', key: '', validated: true, apiKeyId: 'k-2' } },
      },
    });
    expect(element.querySelectorAll('button')).toHaveLength(1);
    await press('Pictorial');
    await until(() => expect(element.querySelector('select')).not.toBeNull());
    expect(sent('POST /api/v1/models')).toEqual([{ capability: 'image', provider: 'PICTORIAL', apiKeyId: 'k-2' }]);

    await choose('Image model', 'easel-2');
    expect(wizard.state().imageConfig).toEqual({ provider: 'PICTORIAL', model: 'easel-2' });
    await choose('Image model', '');
    expect(wizard.state().imageConfig).toBeNull();
  });

  it('drops the earlier choice with another provider, and shows only the last one’s models (#809)', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const { element, fixture, press, until, wizard } = mountWizard(ImageProviderStep, {
      routes: {
        'POST /api/v1/models': ({ body }) =>
          (body as { provider: string }).provider === 'PICTORIAL'
            ? held.then(() => Response.json({ models: ['easel-1'] }))
            : { models: ['mural-1'] },
      },
      state: {
        availableProviders: [PICTORIAL, { ...PICTORIAL, id: 'FRESCO', displayName: 'Fresco' }],
        selectedProviders: ['PICTORIAL', 'FRESCO'],
        imageConfig: { provider: 'PICTORIAL', model: 'easel-1' },
      },
    });
    await press('Fresco');
    expect(wizard.state().imageConfig).toBeNull();
    const offered = () => [...element.querySelectorAll('option')].slice(1).map((o) => o.value);
    await until(() => expect(offered()).toEqual(['mural-1']));
    release();
    for (let i = 0; i < 5; i++) await settle(fixture);
    expect(offered()).toEqual(['mural-1']);
  });

  it('says when no chosen provider paints, and when a list could not be fetched', async () => {
    const none = mountWizard(ImageProviderStep, { state: { selectedProviders: ['GADGETRY'] } });
    await none.says('None of your selected providers support image generation.');
    clearBody();

    const refused = mountWizard(ImageProviderStep, {
      routes: { 'POST /api/v1/models': jsonResponse({ error: 'nope' }, 502) },
      state: { selectedProviders: ['PICTORIAL'] },
    });
    await refused.press('Pictorial');
    await refused.says('Failed to fetch image models');
  });
});
