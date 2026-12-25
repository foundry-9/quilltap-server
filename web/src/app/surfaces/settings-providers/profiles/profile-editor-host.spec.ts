import type { RouteAnswer } from '../../../testing/query-harness';
import { clearBody, pressMouse } from '../../../testing/dom';
import { button, field, hasButton, mountSettings, type } from '../../settings/spec-harness';
import { EDITOR_ROUTES, PROVIDERS, choose, dialog, maybeField, sent, toasts, words } from '../spec-kit';
import { ProfileEditorHost } from './profile-editor-host';
import type { ProfileKind } from '@/lib/profiles/kinds';
import type { ProfileRowOfKind } from './profile-editor';

const SAVE = 'POST /api/v1/connection-profiles';
const PROBE = 'POST /api/v1/models?action=probe';

const STORED = {
  id: 'profile-1', name: 'Hosted', provider: 'ANTHROPIC', modelName: 'claude-haiku-5-5', apiKeyId: 'key-anthropic', baseUrl: null, isDefault: true, parameters: {},
};

function backdrop(): void {
  const overlay = dialog()!.parentElement!;
  pressMouse(overlay);
  overlay.click();
}

describe('qt-profile-editor-host', () => {
  async function mountHost(routes: Record<string, RouteAnswer> = {}) {
    return mountSettings(ProfileEditorHost, { routes: { ...EDITOR_ROUTES, 'GET /api/v1/tags': { tags: [] }, ...routes } });
  }
  async function openNew(kind: ProfileKind, provider?: string, routes: Record<string, RouteAnswer> = {}) {
    const bed = await mountHost(routes);
    bed.instance.openNew(kind, { provider });
    await bed.until(() => expect(dialog()).not.toBeNull());
    return bed;
  }
  async function openEdit<K extends ProfileKind>(kind: K, profile: object, routes: Record<string, RouteAnswer> = {}) {
    const bed = await mountHost(routes);
    bed.instance.openEdit(kind, profile as ProfileRowOfKind[K]);
    await bed.until(() => expect(dialog()).not.toBeNull());
    return bed;
  }

  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('a new connection profile', () => {
    it('starts with no model, and cannot be created until one is given (#625)', async () => {
      const { until } = await openNew('connection');
      expect(dialog()!.getAttribute('aria-labelledby') || dialog()!.getAttribute('aria-label')).toBeTruthy();
      expect(words(dialog())).toContain('Create Connection Profile');
      expect(field<HTMLInputElement>('Model *').value).toBe('');
      type(field<HTMLInputElement>('Name *'), 'Mine');
      await until(() => expect(button('Create Profile').disabled).toBe(true));
      type(field<HTMLInputElement>('Model *'), 'gpt-5');
      await until(() => expect(button('Create Profile').disabled).toBe(false));
    });

    it('names an unnamed profile after its provider and model, and never a named one', async () => {
      const { until } = await openNew('connection', 'OPENAI', {
        'GET /api/v1/connection-profiles': { profiles: [{ ...STORED, name: 'OPENAI/gpt-5' }] },
      });
      type(field<HTMLInputElement>('Model *'), 'gpt-5');
      await until(() => expect(field<HTMLInputElement>('Name *').value).toMatch(/^OPENAI\/gpt-5.+/));
      const name = field<HTMLInputElement>('Name *').value;
      type(field<HTMLInputElement>('Model *'), 'gpt-6');
      await until(() => expect(field<HTMLInputElement>('Name *').value).toBe(name));
    });

    it('lists only non-image types on the "Non-image attachments" line (#621)', async () => {
      const { until } = await openNew('connection');
      choose('Provider *', 'OPENAI');
      await until(() => expect(words()).toContain('Non-image attachments: None'));
      choose('Provider *', 'ANTHROPIC');
      await until(() => expect(words()).toContain('Non-image attachments: PDF documents, Text files (TXT)'));
    });

    it('says a name is taken before the save, ignoring capitals and spaces', async () => {
      const { until } = await openNew('connection', 'OPENAI', { 'GET /api/v1/connection-profiles': { profiles: [STORED] } });
      type(field<HTMLInputElement>('Name *'), ' hosted ');
      await until(() => expect(words()).toContain('Another connection profile already bears this name. Names must be unique.'));
      expect(button('Create Profile').disabled).toBe(true);
    });

    it('shows a refused save, and a fresh opening does not (#255, #294)', async () => {
      const bed = await openNew('connection', 'OLLAMA', {
        [SAVE]: () => new Response('{"error":"The name is spoken for"}', { status: 409 }),
      });
      type(field<HTMLInputElement>('Name *'), 'Mine');
      type(field<HTMLInputElement>('Model *'), 'qwen3');
      await bed.until(() => expect(button('Create Profile').disabled).toBe(false));
      button('Create Profile').click();
      await bed.until(() => expect(words(document.querySelector('[role="alert"]'))).toContain('The name is spoken for'));
      button('Cancel').click();
      await bed.until(() => expect(dialog()).toBeNull());
      bed.instance.openNew('connection', { provider: 'OLLAMA' });
      await bed.until(() => expect(dialog()).not.toBeNull());
      expect(words()).not.toContain('The name is spoken for');
      expect(field<HTMLInputElement>('Name *').value).toBe('');
    });

    it('keeps typed work when a stray click lands on the backdrop (#516), and closes untouched, preselected or not', async () => {
      const bed = await openNew('connection', 'OLLAMA');
      expect(field<HTMLSelectElement>('Provider *').value).toBe('OLLAMA');
      backdrop();
      await bed.until(() => expect(dialog()).toBeNull());
      bed.instance.openNew('connection');
      await bed.until(() => expect(dialog()).not.toBeNull());
      type(field<HTMLInputElement>('Name *'), 'Night shift');
      await bed.until(() => expect(field<HTMLInputElement>('Name *').value).toBe('Night shift'));
      backdrop();
      await bed.until(() => expect(field<HTMLInputElement>('Name *').value).toBe('Night shift'));
    });

    it('clamps Max Tokens to what the fetched model reports', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      let answering = true;
      const { until, requests } = await openNew('connection', 'OPENAI', {
        'POST /api/v1/models': () =>
          answering
            ? { models: ['gpt-3.5-turbo'], modelsWithInfo: [{ id: 'gpt-3.5-turbo', label: 'gpt-3.5-turbo', maxOutputTokens: 8192, contextWindow: 16384 }] }
            : new Response(JSON.stringify({ error: 'The line is dead' }), { status: 502 }),
      });
      expect(field<HTMLInputElement>('Max Tokens').max).toBe('128000');
      choose('API Key *', 'key-openai');
      expect(button('Fetch Models').disabled).toBe(true);
      button('Connect').click();
      await until(() => expect(words(document.querySelector('[role="status"]'))).toContain('All is well'));
      await until(() => expect(button('Fetch Models').disabled).toBe(false));
      button('Fetch Models').click();
      await until(() => expect(words()).toContain('Found 1 models'));
      choose('Model *', 'gpt-3.5-turbo');
      await until(() => expect(field<HTMLInputElement>('Max Tokens').max).toBe('8192'));
      expect(words()).toMatch(/Reported model limit.*8,192/);
      // A fetch that fails clears what was learned of the models with their list (#854).
      answering = false;
      button('Fetch Models').click();
      await until(() => expect(words()).toContain('The line is dead'));
      expect(words()).not.toContain('Found 1 models');
      expect(words()).not.toMatch(/Reported model limit/);
      expect(field<HTMLInputElement>('Model *').value).toBe('gpt-3.5-turbo');
      expect(field<HTMLInputElement>('Max Tokens').max).toBe('128000');
      button('Test Message').click();
      await until(() => expect(sent(requests, PROBE)).toHaveLength(2));
      expect(sent(requests, PROBE)[1]).toMatchObject({ provider: 'OPENAI', apiKeyId: 'key-openai', modelName: 'gpt-3.5-turbo' });
    });
  });

  describe('the key a profile holds (Bugs 76 and 81)', () => {
    it('is not saved with a provider that takes none', async () => {
      const { until, requests } = await openNew('connection');
      choose('Provider *', 'ANTHROPIC');
      await until(() => expect(maybeField('API Key *')).not.toBeNull());
      choose('API Key *', 'key-anthropic');
      choose('Provider *', 'OLLAMA');
      await until(() => expect(maybeField('API Key *') ?? maybeField('API Key')).toBeNull());
      type(field<HTMLInputElement>('Name *'), 'Local');
      type(field<HTMLInputElement>('Model *'), 'qwen3');
      await until(() => expect(button('Create Profile').disabled).toBe(false));
      button('Create Profile').click();
      await until(() => expect(sent(requests, SAVE)).toHaveLength(1));
      expect(sent(requests, SAVE)[0]).toMatchObject({ provider: 'OLLAMA', apiKeyId: null, baseUrl: 'http://localhost:11434' });
    });

    it('is neither sent nor saved after a hosted to hosted switch, where the select reads blank, and comes back with its provider', async () => {
      const { until, requests } = await openNew('connection');
      choose('Provider *', 'ANTHROPIC');
      await until(() => expect(maybeField('API Key *')).not.toBeNull());
      choose('API Key *', 'key-anthropic');
      choose('Provider *', 'OPENAI');
      await until(() => expect(field<HTMLSelectElement>('API Key *').value).toBe(''));
      button('Connect').click();
      await until(() => expect(words()).toContain('API Key is required for this provider'));
      expect(sent(requests, PROBE)).toHaveLength(0);

      choose('Provider *', 'ANTHROPIC');
      await until(() => expect(field<HTMLSelectElement>('API Key *').value).toBe('key-anthropic'));
      button('Connect').click();
      await until(() => expect(sent(requests, PROBE)[0]).toMatchObject({ provider: 'ANTHROPIC', apiKeyId: 'key-anthropic', capability: 'chat' }));

      choose('Provider *', 'OPENAI');
      type(field<HTMLInputElement>('Name *'), 'Hosted');
      type(field<HTMLInputElement>('Model *'), 'gpt-4');
      await until(() => expect(button('Create Profile').disabled).toBe(false));
      button('Create Profile').click();
      await until(() => expect(sent(requests, SAVE)[0]).toMatchObject({ provider: 'OPENAI', apiKeyId: null }));
    });

    it('is offered unstarred to a provider that takes one without demanding it, and may be left out', async () => {
      const { until, requests } = await openNew('connection', 'OPENAI_COMPATIBLE');
      expect(maybeField('API Key *')).toBeNull();
      expect(field<HTMLSelectElement>('API Key').options[0]!.textContent?.trim()).toBe('None — the endpoint needs no key');
      choose('API Key', 'key-hosted');
      button('Connect').click();
      await until(() => expect(sent(requests, PROBE)[0]).toMatchObject({ provider: 'OPENAI_COMPATIBLE', apiKeyId: 'key-hosted' }));
      choose('API Key', '');
      type(field<HTMLInputElement>('Name *'), 'Local');
      type(field<HTMLInputElement>('Model *'), 'qwen3');
      await until(() => expect(button('Create Profile').disabled).toBe(false));
      button('Create Profile').click();
      await until(() => expect(sent(requests, SAVE)[0]).toMatchObject({ apiKeyId: null }));
    });
  });

  describe('the address a profile holds (Bug 73)', () => {
    it('is filled for a provider that needs one, hidden from the rest, and neither sent nor saved for them', async () => {
      const { until, requests } = await openNew('connection', 'OLLAMA');
      expect(field<HTMLInputElement>('Base URL *').value).toBe('http://localhost:11434');
      choose('Provider *', 'OPENAI');
      await until(() => expect(maybeField('Base URL *')).toBeNull());
      choose('API Key *', 'key-openai');
      button('Connect').click();
      await until(() => expect(sent(requests, PROBE)).toHaveLength(1));
      expect(sent(requests, PROBE)[0]).not.toHaveProperty('baseUrl');
      type(field<HTMLInputElement>('Name *'), 'Hosted');
      type(field<HTMLInputElement>('Model *'), 'gpt-4');
      await until(() => expect(button('Create Profile').disabled).toBe(false));
      button('Create Profile').click();
      await until(() => expect(sent(requests, SAVE)[0]).toMatchObject({ provider: 'OPENAI', baseUrl: '' }));
    });

    it('keeps a typed endpoint across a visit to another provider', async () => {
      const { until } = await openNew('connection', 'OPENAI_COMPATIBLE');
      type(field<HTMLInputElement>('Base URL *'), 'http://box.local:9090/v1');
      choose('Provider *', 'OLLAMA');
      await until(() => expect(field<HTMLSelectElement>('Provider *').value).toBe('OLLAMA'));
      choose('Provider *', 'OPENAI_COMPATIBLE');
      await until(() => expect(field<HTMLInputElement>('Base URL *').value).toBe('http://box.local:9090/v1'));
    });
  });

  describe('a stored connection profile', () => {
    const PUT = 'PUT /api/v1/connection-profiles/profile-1';
    const routes = { [PUT]: { id: 'profile-1' }, 'GET /api/v1/connection-profiles/profile-1?action=context-window': { description: 'Budgeted at 200,000 tokens.' } };

    it('leaves absent sampling values absent on save (#256)', async () => {
      const { until, requests } = await openEdit('connection', STORED, routes);
      expect(words(dialog())).toContain('Edit Connection Profile');
      await until(() => expect(words()).toContain('Budgeted at 200,000 tokens.'));
      button('Update Profile').click();
      await until(() => expect(sent(requests, PUT)).toHaveLength(1));
      const parameters = sent(requests, PUT)[0]!['parameters'];
      expect(parameters).not.toHaveProperty('max_tokens');
      expect(parameters).not.toHaveProperty('temperature');
      expect(parameters).not.toHaveProperty('top_p');
      await until(() => expect(dialog()).toBeNull());
    });

    it('still sends a sampling value it stores', async () => {
      const { until, requests } = await openEdit('connection', { ...STORED, parameters: { max_tokens: 2048, temperature: 0.4 } }, routes);
      button('Update Profile').click();
      await until(() => expect(sent(requests, PUT)[0]!['parameters']).toMatchObject({ max_tokens: 2048, temperature: 0.4 }));
    });

    it('heals a row written with a key its provider cannot take, and never sends that key to the provider', async () => {
      const { until, requests } = await openEdit('connection', { ...STORED, provider: 'OLLAMA', baseUrl: 'http://localhost:11434' }, routes);
      await until(() => expect(sent(requests, 'POST /api/v1/models')).toHaveLength(1));
      expect(sent(requests, 'POST /api/v1/models')[0]).not.toHaveProperty('apiKeyId');
      button('Update Profile').click();
      await until(() => expect(sent(requests, PUT)[0]).toMatchObject({ apiKeyId: null }));
    });

    it('leaves a stored key and address alone when the lists could not be read', async () => {
      const failed = () => new Response('{"error":"The catalogue is out"}', { status: 500 });
      const { until, requests } = await openEdit('connection', { ...STORED, baseUrl: 'http://box.local' }, {
        ...routes, 'GET /api/v1/providers': failed, 'GET /api/v1/api-keys': failed,
      });
      expect(hasButton('Retry')).toBe(true);
      expect(maybeField('Provider *')).toBeNull();
      button('Update Profile').click();
      await until(() => expect(sent(requests, PUT)[0]).toMatchObject({ apiKeyId: 'key-anthropic', baseUrl: 'http://box.local' }));
    });

    it('hides everything provider-backed for the Courier', async () => {
      const { until } = await openEdit('connection', STORED, routes);
      choose('Transport *', 'courier');
      await until(() => expect(maybeField('Provider *')).toBeNull());
      expect(hasButton('Connect')).toBe(false);
      expect(words()).toContain('Manual / clipboard mode.');
    });
  });

  describe('Auto-Configure', () => {
    it('asks with the draft and says where each figure came from', async () => {
      const { until, requests } = await openNew('connection', 'OPENAI', {
        'POST /api/v1/connection-profiles?action=auto-configure': {
          suggestions: {
            maxContext: 400000, maxTokens: 16000, temperature: 0.9, topP: 1, modelClass: 'Standard', capability: null, isDangerousCompatible: false,
            supportsTools: false, supportsImages: true, pseudoToolMode: 'simple-json', searchSources: [], catalogError: 'it is shut on Sundays',
            fieldSources: { maxContext: { kind: 'provider', label: 'the provider’s catalogue' } },
          },
        },
      });
      expect(button('Auto-Configure').disabled).toBe(true);
      type(field<HTMLInputElement>('Model *'), 'gpt-5');
      await until(() => expect(button('Auto-Configure').disabled).toBe(false));
      button('Auto-Configure').click();
      await until(() => expect(words()).toContain('Configuration applied. Here is where each figure came from:'));
      expect(sent(requests, 'POST /api/v1/connection-profiles?action=auto-configure')[0]).toEqual({
        provider: 'OPENAI', modelName: 'gpt-5', baseUrl: null, apiKeyId: null,
      });
      await until(() => expect(field<HTMLInputElement>('Max Tokens').value).toBe('16000'));
      expect(words()).toMatch(/Context window\s*400,000\s*— the provider’s catalogue/);
      expect(words()).toMatch(/Native tool calling\s*no\s*— unknown/);
      expect(words()).toContain('This route does not offer native tool calling, so the tool format has been set to Simple JSON.');
      expect(words()).toContain('The provider’s own catalogue could not be consulted (it is shut on Sundays); other sources were used.');
    });

    it('shows a refusal in the dialog', async () => {
      const { until } = await openNew('connection', 'OPENAI', {
        'POST /api/v1/connection-profiles?action=auto-configure': () => new Response('{"error":"No oracle is appointed"}', { status: 400 }),
      });
      type(field<HTMLInputElement>('Model *'), 'gpt-5');
      await until(() => expect(button('Auto-Configure').disabled).toBe(false));
      button('Auto-Configure').click();
      await until(() => expect(words(document.querySelector('[role="alert"]'))).toContain('No oracle is appointed'));
    });
  });

  describe('the image profile editor', () => {
    const SCHEMA = { 'GET /api/v1/image-profiles': { profiles: [] } };
    const IMAGE_SAVE = 'POST /api/v1/image-profiles';

    it('chooses the only key a provider needs, and again when the provider changes', async () => {
      const { until } = await openNew('image', undefined, SCHEMA);
      choose('Provider *', 'ACME_PAINT');
      await until(() => expect(field<HTMLSelectElement>('API Key *').value).toBe('key-acme'));
    });

    it('requires a key of a provider that needs one', async () => {
      const { until, requests } = await openNew('image', 'ACME_PAINT', { ...SCHEMA, 'GET /api/v1/api-keys': { apiKeys: [] } });
      expect(words()).toContain('No Acme Paint API keys found.');
      type(field<HTMLInputElement>('Name *'), 'Acme');
      await until(() => expect(button('Create Profile').disabled).toBe(false));
      button('Create Profile').click();
      await until(() => expect(words()).toContain('API key is required'));
      expect(sent(requests, IMAGE_SAVE)).toHaveLength(0);
    });

    it('saves without a key where the provider needs none', async () => {
      const { until, requests } = await openNew('image', 'EASEL', SCHEMA);
      expect(maybeField('API Key *') ?? maybeField('API Key')).toBeNull();
      type(field<HTMLInputElement>('Name *'), 'Easel');
      await until(() => expect(button('Create Profile').disabled).toBe(false));
      button('Create Profile').click();
      await until(() => expect(sent(requests, IMAGE_SAVE)[0]).toMatchObject({ provider: 'EASEL', apiKeyId: '' }));
    });

    it('takes an address where the plugin needs one, and sends it to the list, the probe and the save', async () => {
      const { until, requests } = await openNew('image', 'EASEL_LOCAL', SCHEMA);
      expect(field<HTMLInputElement>('Base URL *').value).toBe('http://localhost:7860');
      type(field<HTMLInputElement>('Base URL *'), 'http://studio.local:7860');
      await until(() => expect(field<HTMLInputElement>('Base URL *').value).toBe('http://studio.local:7860'));
      button('Test').click();
      await until(() => expect(sent(requests, PROBE)[0]).toMatchObject({ capability: 'image', baseUrl: 'http://studio.local:7860' }));
      await until(() => expect(sent(requests, 'POST /api/v1/models').some((body) => body['baseUrl'] === 'http://studio.local:7860')).toBe(true));
      type(field<HTMLInputElement>('Name *'), 'Studio');
      await until(() => expect(button('Create Profile').disabled).toBe(false));
      button('Create Profile').click();
      await until(() => expect(sent(requests, IMAGE_SAVE)[0]).toMatchObject({ provider: 'EASEL_LOCAL', baseUrl: 'http://studio.local:7860' }));
    });

    it('says what a test answered, until what it tested changes', async () => {
      const { until, requests } = await openNew('image', 'ACME_PAINT', SCHEMA);
      expect(maybeField('Base URL *')).toBeNull();
      button('Test').click();
      await until(() => expect(words(document.querySelector('[role="status"]'))).toContain('All is well'));
      expect(sent(requests, PROBE)[0]).toMatchObject({ provider: 'ACME_PAINT', apiKeyId: 'key-acme' });
      choose('API Key *', '');
      await until(() => expect(document.querySelector('[role="status"]')).toBeNull());
    });
  });

  describe('the embedding profile editor', () => {
    const EMBED_SAVE = 'POST /api/v1/embedding-profiles';
    const EXISTING = { id: 'emb-1', name: 'Local', provider: 'BUILTIN', apiKeyId: null, baseUrl: null, modelName: 'tfidf-bm25-v1', dimensions: null, isDefault: false };
    const PUT = 'PUT /api/v1/embedding-profiles/emb-1';
    const announced = () => toasts().filter((toast) => toast.type === 'info');

    it('probes with its model, once one is chosen, and says how wide its vectors are', async () => {
      const { until, requests } = await openNew('embedding', 'VECTORY', {
        [PROBE]: { ok: true, capability: 'embedding', provider: 'VECTORY', dimensions: 1024 },
      });
      expect(field<HTMLSelectElement>('API Key *').value).toBe('key-vectory');
      expect(button('Test').disabled).toBe(true);
      expect(button('Test').title).toBe('Choose a model first');
      type(field<HTMLInputElement>('Model *'), 'vec-large');
      await until(() => expect(button('Test').disabled).toBe(false));
      button('Test').click();
      await until(() => expect(words()).toMatch(/1024-dimension vectors/));
      expect(sent(requests, PROBE)[0]).toMatchObject({ capability: 'embedding', provider: 'VECTORY', apiKeyId: 'key-vectory', modelName: 'vec-large' });
    });

    it('announces the re-embedding the server queued, and queues none of its own (#258)', async () => {
      const { until, requests } = await openEdit('embedding', EXISTING, { [PUT]: { id: 'emb-1', reembeddingTriggered: true } });
      field('Set as default embedding profile').click();
      button('Update Profile').click();
      await until(() => expect(dialog()).toBeNull());
      expect(sent(requests, PUT)).toHaveLength(1);
      expect(requests.some((one) => one.url.includes('action=reindex'))).toBe(false);
      expect(announced()).toHaveLength(1);
    });

    it('does so for a new default profile too', async () => {
      const { until, requests } = await openNew('embedding', 'BUILTIN');
      type(field<HTMLInputElement>('Name *'), 'Fresh');
      field('Set as default embedding profile').click();
      await until(() => expect(button('Create Profile').disabled).toBe(false));
      button('Create Profile').click();
      await until(() => expect(dialog()).toBeNull());
      expect(sent(requests, EMBED_SAVE)[0]).toMatchObject({ name: 'Fresh', modelName: 'tfidf-bm25-v1', isDefault: true, apiKeyId: null });
      expect(announced()).toHaveLength(1);
    });

    it('announces nothing when the default is left alone', async () => {
      const { until } = await openEdit('embedding', EXISTING, { [PUT]: { id: 'emb-1', reembeddingTriggered: false } });
      button('Update Profile').click();
      await until(() => expect(dialog()).toBeNull());
      expect(announced()).toHaveLength(0);
    });

    describe('with a server that calls `x` by the name `x:latest` (#1087)', () => {
      const MODELS = 'POST /api/v1/models';
      const NOMIC = { id: 'nomic-embed-text', name: 'Nomic Embed Text', dimensions: 768 };
      const MXBAI = { id: 'mxbai-embed-large', name: 'MxBai Embed Large', dimensions: 1024 };
      const LOCAL = { ...EXISTING, provider: 'OLLAMA', baseUrl: 'http://localhost:11434', modelName: 'nomic-embed-text', dimensions: 768, isDefault: true };
      const offered = () => [...field<HTMLSelectElement>('Model *').options].map((one) => one.value).filter(Boolean);
      const chosen = () => field<HTMLSelectElement>('Model *').value;

      /** The plugin declares two models; the server has `installed`. */
      const ollama = (...installed: { id: string; name: string; dimensions?: number }[]): Record<string, RouteAnswer> => ({
        'GET /api/v1/providers': { providers: PROVIDERS.map((row) => (row.name === 'OLLAMA' ? { ...row, kinds: ['chat', 'embedding'] } : row)) },
        [MODELS]: ({ body }) => ({ modelsWithInfo: (body as { source?: string }).source === 'provider' ? installed : [NOMIC, MXBAI] }),
        [PUT]: { id: 'emb-1', reembeddingTriggered: false },
      });
      type Bed = Awaited<ReturnType<typeof mountHost>>;
      async function listed(bed: Bed) {
        await bed.until(() => expect(field('Model *').tagName).toBe('SELECT'));
      }
      async function fetchInstalled(bed: Bed) {
        await listed(bed);
        button('Fetch Installed Models').click();
        await bed.until(() => expect(sent(bed.requests, MODELS).some((one) => one['source'] === 'provider')).toBe(true));
        await bed.until(() => expect(button('Fetch Installed Models').disabled).toBe(false));
      }

      it('offers the installed model once, and still a declared one that is not installed', async () => {
        const bed = await openNew('embedding', 'OLLAMA', ollama({ ...NOMIC, id: 'nomic-embed-text:latest' }));
        await fetchInstalled(bed);
        expect(offered()).toEqual(['mxbai-embed-large', 'nomic-embed-text:latest']);
        choose('Model *', 'nomic-embed-text:latest');
        await bed.until(() => expect(field<HTMLInputElement>('Dimensions (optional)').value).toBe('768'));
      });

      it('keeps the name a profile was saved under, chosen and sent as it was', async () => {
        const bed = await openEdit('embedding', LOCAL, ollama({ ...NOMIC, id: 'nomic-embed-text:latest' }));
        await fetchInstalled(bed);
        expect(offered()).toEqual(['mxbai-embed-large', 'nomic-embed-text']);
        expect(chosen()).toBe('nomic-embed-text');
        // A look at another model does not lose the saved name.
        choose('Model *', 'mxbai-embed-large');
        await bed.until(() => expect(chosen()).toBe('mxbai-embed-large'));
        expect(offered()).toEqual(['mxbai-embed-large', 'nomic-embed-text']);
        choose('Model *', 'nomic-embed-text');
        await bed.until(() => expect(chosen()).toBe('nomic-embed-text'));
        button('Update Profile').click();
        await bed.until(() => expect(dialog()).toBeNull());
        expect(sent(bed.requests, PUT)[0]).toMatchObject({ modelName: 'nomic-embed-text', dimensions: 768 });
      });

      it('shows a profile saved as `x:latest` as chosen before anything is fetched', async () => {
        const bed = await openEdit('embedding', { ...LOCAL, modelName: 'nomic-embed-text:latest' }, ollama());
        await listed(bed);
        expect(chosen()).toBe('nomic-embed-text:latest');
        expect(offered()).toEqual(['mxbai-embed-large', 'nomic-embed-text:latest']);
        expect(words()).toContain('Nomic Embed Text — 768 dimensions');
      });

      it('keeps a declared model chosen on a new profile when the fetch names it otherwise', async () => {
        const bed = await openNew('embedding', 'OLLAMA', ollama({ ...NOMIC, id: 'nomic-embed-text:latest' }));
        await listed(bed);
        choose('Model *', 'nomic-embed-text');
        await fetchInstalled(bed);
        expect(chosen()).toBe('nomic-embed-text');
        expect(offered()).toEqual(['mxbai-embed-large', 'nomic-embed-text']);
      });

      it('offers a model under any other tag as one of its own', async () => {
        const bed = await openEdit('embedding', LOCAL, ollama({ id: 'nomic-embed-text:v1.5', name: 'nomic-embed-text:v1.5' }));
        await fetchInstalled(bed);
        expect(offered()).toEqual(['mxbai-embed-large', 'nomic-embed-text', 'nomic-embed-text:v1.5']);
        expect(chosen()).toBe('nomic-embed-text');
      });
    });
  });

  it('draws a provider’s own options, and one of them may turn the model into free text', async () => {
    const schema = {
      groups: [{ title: 'House Options', fields: [
        { key: 'useCustomModel', label: 'Name the model by hand', type: 'boolean', default: false, affects: 'modelInput' },
        { key: 'verbosity', label: 'Verbosity', type: 'enum', default: 'low', enumValues: [{ value: 'low', label: 'Low' }, { value: 'high', label: 'High' }] },
      ] }],
    };
    const { until, requests } = await openNew('connection', 'OLLAMA', {
      'GET /api/v1/providers': { providers: PROVIDERS.map((row) => (row.name === 'OLLAMA' ? { ...row, optionsSchema: schema } : row)) },
      'POST /api/v1/models': { models: ['qwen3', 'gemma'], modelsWithInfo: [] },
    });
    button('Fetch Models').click();
    await until(() => expect(document.querySelector('select[id$="-model"]')).not.toBeNull());
    field('Name the model by hand').click();
    await until(() => expect(field<HTMLInputElement>('Model *').tagName).toBe('INPUT'));
    expect(document.querySelectorAll('datalist option')).toHaveLength(2);
    choose('Verbosity', 'high');
    type(field<HTMLInputElement>('Model *'), 'a/model-of-my-own');
    await until(() => expect(button('Create Profile').disabled).toBe(false));
    button('Create Profile').click();
    await until(() => expect(sent(requests, SAVE)[0]).toMatchObject({ modelName: 'a/model-of-my-own', parameters: { useCustomModel: true, verbosity: 'high' } }));
  });

  // The sentences with typographic quotes and dashes, as they read on screen.
  it('says each note of the forms in full', async () => {
    const bed = await openNew('connection', 'OPENAI');
    for (const said of [
      ", so it can only continue that character's line. Unticked, the same instruction is given in prose and the model is left to begin the turn itself — the default, and quite enough for any modern model. Tick it only for a weaker model that insists on speaking for the whole company; never for one that refuses an opened turn, swallows its reasoning behind one, or answers it with gibberish.",
      "A class is the measure of a model's hat — how much it can hold at once — and says nothing of the head beneath it.",
    ]) {
      expect(words()).toContain(said);
    }
    expect([...field<HTMLSelectElement>('Tool format').options].map((one) => one.textContent?.trim())).toContain('Simple JSON (<tool_call>…)');
    choose('Transport *', 'courier');
    await bed.until(() =>
      expect(words()).toContain(
        "After the character's first paste-back in a chat, render only what's new since the last reply — the desktop LLM remembers the rest. The bubble still keeps a full-context fallback you can swap to if your destination LLM has lost the conversation.",
      ),
    );
    expect(words()).toContain(
      "The Courier does not expose tools, web search, or image uploads. Memories, character manifestos, scene state, and wardrobe context are all still bundled into the prompt as normal — the external LLM just doesn't have any way to call back into Quilltap.",
    );
    bed.instance.openNew('embedding', { provider: 'VECTORY' });
    await bed.until(() => expect(words()).toContain("Leave empty to use the model's default dimensions"));
  });

  it('shows the load error with Retry in place of the provider picker, and Retry brings the catalogue', async () => {
    let answers = 0;
    const { until } = await openNew('image', undefined, {
      'GET /api/v1/providers': () => (answers++ === 0 ? new Response('{"error":"The catalogue is out"}', { status: 500 }) : EDITOR_ROUTES['GET /api/v1/providers']),
    });
    expect(maybeField('Provider *')).toBeNull();
    button('Retry').click();
    await until(() => expect([...field<HTMLSelectElement>('Provider *').options].map((one) => one.value)).toEqual(['ACME_PAINT', 'EASEL', 'EASEL_LOCAL']));
  });

  it('reads the kind’s list and the keys again after a save', async () => {
    const bed = await openNew('connection', 'OLLAMA');
    const reads = (url: string) => bed.requests.filter((one) => one.method === 'GET' && one.url === url).length;
    const before = reads('/api/v1/providers');
    const invalidated = vi.spyOn(bed.client, 'invalidateQueries');
    type(field<HTMLInputElement>('Name *'), 'Mine');
    type(field<HTMLInputElement>('Model *'), 'qwen3');
    await bed.until(() => expect(button('Create Profile').disabled).toBe(false));
    button('Create Profile').click();
    await bed.until(() => expect(dialog()).toBeNull());
    expect(invalidated.mock.calls.map(([filters]) => filters?.queryKey?.[0])).toEqual(['connection-profiles', 'api-keys']);
    bed.instance.openNew('connection');
    await bed.until(() => expect(reads('/api/v1/providers')).toBe(before + 1));
  });
});
