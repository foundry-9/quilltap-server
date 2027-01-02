import type { RouteAnswer } from '../../../testing/query-harness';
import { clearBody, pressKey, pressMouse } from '../../../testing/dom';
import { button, field, hasButton, mountSettings, type } from '../../settings/spec-harness';
import { EDITOR_ROUTES, KEYS, choose, dialog, sent, toasts, words } from '../spec-kit';
import { ApiKeysCard } from './api-keys-card';

/** The files saved: jsdom has no object URLs and follows no download link. */
const saved: { blob: Blob; name: string }[] = [];

const LIST = 'GET /api/v1/api-keys';
const SWEEP = 'POST /api/v1/api-keys?action=auto-associate';
/** Not a key: a phrase no one could take for one. */
const PRETEND_KEY = 'obviously-not-a-real-key';

describe('qt-api-keys-card', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    saved.length = 0;
  });

  async function open(routes: Record<string, RouteAnswer> = {}) {
    const bed = await mountSettings(ApiKeysCard, {
      routes: { ...EDITOR_ROUTES, [SWEEP]: { associations: [] }, ...routes },
    });
    await bed.until(() => expect(words(bed.element)).toMatch(/Your API Keys \(/));
    const reads = () => bed.requests.filter((one) => one.method === 'GET' && one.url === '/api/v1/api-keys').length;
    return { ...bed, reads };
  }
  const card = (label: string) => [...document.querySelectorAll<HTMLElement>('qt-api-key-card')].find((one) => one.textContent?.includes(label))!;

  it('lists the keys by title with a masked preview, and never a key', async () => {
    const { element } = await open({
      [LIST]: { apiKeys: [{ ...KEYS[2], label: 'Zinc', lastUsed: '2026-11-02T12:00:00Z' }, { ...KEYS[0], label: 'The Brass key' }] },
    });
    expect(words(element)).toContain('Your API Keys (2)');
    expect([...element.querySelectorAll('qt-api-key-card')].map((one) => /Zinc|The Brass key/.exec(one.textContent ?? '')?.[0])).toEqual(['The Brass key', 'Zinc']);
    expect(words(card('Zinc'))).toContain('OPENAI • ••••fake');
    expect(words(card('Zinc'))).toContain('Last used:');
    expect(words(card('The Brass key'))).not.toContain('Last used:');
  });

  it('says there are none, with Export out of reach', async () => {
    await open({ [LIST]: { apiKeys: [] } });
    expect(words()).toContain('No API keys yet');
    expect(button('Export').disabled).toBe(true);
    button('Add API Key').click();
    await vi.waitFor(() => expect(dialog()).not.toBeNull());
  });

  it('links profiles to keys as it opens, and says so', async () => {
    const { until } = await open({ [SWEEP]: { associations: [{ profileName: 'Daily', keyLabel: 'Anthropic key' }, { profileName: 'Recall', keyLabel: 'Vectory key' }] } });
    await until(() =>
      expect(toasts().map((toast) => toast.message)).toEqual([
        'Daily linked to API key "Anthropic key"', 'Recall linked to API key "Vectory key"',
      ]),
    );
  });

  it('says nothing when that sweep fails', async () => {
    const { until, requests } = await open({ [SWEEP]: () => new Response('{"error":"No"}', { status: 500 }) });
    await until(() => expect(sent(requests, SWEEP)).toHaveLength(1));
    expect(toasts()).toEqual([]);
  });

  it('tests one key, and shows the latest answer under it alone', async () => {
    const { until } = await open({
      'POST /api/v1/api-keys/key-openai?action=test': { valid: true },
      'POST /api/v1/api-keys/key-acme?action=test': { valid: false, error: 'It has lapsed' },
      'POST /api/v1/api-keys/key-vectory?action=test': () => new Response('{"error":"No line"}', { status: 502 }),
    });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    button('Test', card('OpenAI key')).click();
    await until(() => expect(words(card('OpenAI key'))).toContain('✓ Key is valid'));
    button('Test', card('Acme key')).click();
    await until(() => expect(words(card('Acme key'))).toContain('✗ It has lapsed'));
    expect(words(card('OpenAI key'))).not.toContain('Key is valid');
    button('Test', card('Vectory key')).click();
    await until(() => expect(words(card('Vectory key'))).toContain('Connection failed'));
  });

  describe('a key that is switched off', () => {
    const PUT = 'PUT /api/v1/api-keys/key-acme';
    const switchName = 'Switch on the key “Acme key”';
    function withOff(routes: Record<string, RouteAnswer> = {}) {
      let isActive = false;
      return open({
        [LIST]: () => ({ apiKeys: KEYS.map((key) => (key.id === 'key-acme' ? { ...key, isActive } : key)) }),
        [PUT]: () => {
          isActive = true;
          return { apiKey: { id: 'key-acme', isActive } };
        },
        ...routes,
      });
    }

    it('says so on its card alone, and offers the switch in place of the test', async () => {
      await withOff();
      expect(words(card('Acme key'))).toContain('Switched off');
      expect(hasButton('Test', card('Acme key'))).toBe(false);
      expect(button(switchName, card('Acme key')).textContent?.trim()).toBe('Switch on');
      expect(words(card('OpenAI key'))).not.toContain('Switched off');
      expect(hasButton('Test', card('OpenAI key'))).toBe(true);
    });

    it('is switched on by its button, and the list is read again', async () => {
      const { until, requests } = await withOff();
      button(switchName, card('Acme key')).click();
      await until(() => expect(words(card('Acme key'))).not.toContain('Switched off'));
      expect(sent(requests, PUT)).toEqual([{ isActive: true }]);
      expect(hasButton('Test', card('Acme key'))).toBe(true);
    });

    it('shows why it could not be switched on, and stays off', async () => {
      const { until } = await withOff({ [PUT]: () => new Response('{"error":"The switch is stuck"}', { status: 500 }) });
      button(switchName, card('Acme key')).click();
      await until(() => expect(words(card('Acme key'))).toContain('The switch is stuck'));
      expect(words(card('Acme key'))).toContain('Switched off');
    });
  });

  it('deletes a key only once confirmed, and reads the list again', async () => {
    const { until, requests, reads } = await open({ 'DELETE /api/v1/api-keys/key-acme': { success: true } });
    const deletes = () => requests.filter((one) => one.method === 'DELETE').map((one) => one.url);
    button('Delete', card('Acme key')).click();
    await until(() => expect(words(card('Acme key'))).toContain('Delete this API key?'));
    expect(deletes()).toEqual([]);
    const before = reads();
    button('Delete key', card('Acme key')).click();
    await until(() => expect(deletes()).toEqual(['/api/v1/api-keys/key-acme']));
    await until(() => expect(reads()).toBe(before + 1));
    await until(() => expect(words(card('Acme key'))).not.toContain('Delete this API key?'));
  });

  it('shows why a key could not be deleted', async () => {
    const { until, element } = await open({ 'DELETE /api/v1/api-keys/key-acme': () => new Response('{"error":"It is in use"}', { status: 409 }) });
    button('Delete', card('Acme key')).click();
    await until(() => button('Delete key'));
    button('Delete key').click();
    await until(() => expect(words(element)).toContain('It is in use'));
  });

  describe('adding a key', () => {
    async function openModal(routes: Record<string, RouteAnswer> = {}) {
      const bed = await open(routes);
      button('+ Add API Key').click();
      await bed.until(() => expect(dialog()).not.toBeNull());
      return bed;
    }
    const providersOffered = () => [...field<HTMLSelectElement>('Provider *').options].map((one) => one.textContent?.trim());

    it('waits for the providers, then offers those that may hold a key, by title (Bug 81)', async () => {
      let arrive: () => void = () => undefined;
      const bed = await open();
      await bed.until(() => expect(sent(bed.requests, SWEEP)).toHaveLength(1));
      const answer = window.fetch;
      const arrived = new Promise<void>((resolve) => (arrive = resolve));
      vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
        if (url === '/api/v1/providers') await arrived;
        return answer(url, init);
      });
      button('+ Add API Key').click();
      // Not `until`: it waits for the requests to settle, and this one has not.
      await vi.waitFor(() => expect(dialog()).not.toBeNull());
      expect(words(dialog())).toContain('Loading providers...');
      expect(field<HTMLSelectElement>('Provider *').disabled).toBe(true);
      expect(button('Create API Key').disabled).toBe(true);
      arrive();
      await bed.until(() => expect(field<HTMLSelectElement>('Provider *').disabled).toBe(false));
      expect(providersOffered()).toEqual(['Select a provider', 'Acme Paint', 'Anthropic', 'OpenAI', 'OpenAI-Compatible', 'Vectory']);
    });

    it('offers nothing, but still answers, when the providers cannot be read', async () => {
      const { until } = await openModal({ 'GET /api/v1/providers': () => new Response('{}', { status: 500 }) });
      await until(() => expect(field<HTMLSelectElement>('Provider *').disabled).toBe(false));
      expect(providersOffered()).toEqual(['Select a provider']);
    });

    it('sends the key once, in the body alone, then forgets it', async () => {
      const { until, requests, reads } = await openModal({
        'POST /api/v1/api-keys': { apiKey: { id: 'key-new', associations: [{ profileName: 'Daily', keyLabel: 'Household' }] } },
      });
      expect(field<HTMLInputElement>('API Key *').type).toBe('password');
      type(field<HTMLInputElement>('Label *'), 'Household');
      choose('Provider *', 'ANTHROPIC');
      await until(() => expect(button('Create API Key').disabled).toBe(true));
      type(field<HTMLInputElement>('API Key *'), PRETEND_KEY);
      await until(() => expect(button('Create API Key').disabled).toBe(false));
      const before = reads();
      button('Create API Key').click();
      await until(() => expect(dialog()).toBeNull());
      expect(sent(requests, 'POST /api/v1/api-keys')).toEqual([{ label: 'Household', provider: 'ANTHROPIC', apiKey: PRETEND_KEY }]);
      expect(requests.filter((one) => one.url.includes(PRETEND_KEY))).toEqual([]);
      expect(reads()).toBe(before + 1);
      expect(toasts()[0]?.message).toBe('Daily linked to API key "Household"');
      expect(document.documentElement.innerHTML).not.toContain(PRETEND_KEY);
      button('+ Add API Key').click();
      await until(() => expect(field<HTMLInputElement>('API Key *').value).toBe(''));
    });

    it('asks before a half-typed key is thrown away, and not before (#854)', async () => {
      const { until } = await openModal();
      const strayClick = () => pressMouse(dialog()!.parentElement!);
      strayClick();
      await until(() => expect(dialog()).toBeNull());
      button('+ Add API Key').click();
      await until(() => expect(dialog()).not.toBeNull());
      type(field<HTMLInputElement>('API Key *'), PRETEND_KEY);
      strayClick();
      await until(() => expect(field<HTMLInputElement>('API Key *').value).toBe(PRETEND_KEY));
      pressKey('Escape', dialog()!);
      await until(() => expect(hasButton('Keep editing')).toBe(true));
      button('Discard changes').click();
      await until(() => expect(dialog()).toBeNull());
    });

    it('stays open over a refusal, with the server’s reason', async () => {
      const { until } = await openModal({ 'POST /api/v1/api-keys': () => new Response('{"error":"That label is taken"}', { status: 409 }) });
      type(field<HTMLInputElement>('Label *'), 'Household');
      type(field<HTMLInputElement>('API Key *'), PRETEND_KEY);
      choose('Provider *', 'ANTHROPIC');
      await until(() => expect(button('Create API Key').disabled).toBe(false));
      button('Create API Key').click();
      await until(() => expect(words(dialog())).toContain('That label is taken'));
      expect(words(dialog())).not.toContain(PRETEND_KEY);
    });
  });

  const FILE = {
    format: 'quilltap-apikeys', version: 1, exportedAt: '2026-11-02T12:00:00Z', keyCount: 2,
    encryption: { algorithm: 'a', kdf: 'k', kdfIterations: 1, salt: 's' }, payload: { ciphertext: 'c', iv: 'i', authTag: 't' }, signature: 'sig',
  };

  describe('exporting the keys', () => {
    const EXPORT = 'POST /api/v1/api-keys?action=export';
    async function openExport(routes: Record<string, RouteAnswer>) {
      const bed = await open(routes);
      button('Export').click();
      await bed.until(() => expect(words(dialog())).toContain(`You are about to export ${KEYS.length} API keys.`));
      return bed;
    }

    it('wants a passphrase of eight characters, given twice, then saves the encrypted file', async () => {
      let blob: Blob | undefined;
      URL.createObjectURL = (made) => {
        blob = made as Blob;
        return 'blob:keys';
      };
      URL.revokeObjectURL = () => undefined;
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
        saved.push({ blob: blob!, name: this.download });
      });
      const { until, requests } = await openExport({ [EXPORT]: FILE });
      type(field<HTMLInputElement>('Passphrase *'), 'much too secret');
      type(field<HTMLInputElement>('Confirm Passphrase *'), 'much too');
      await until(() => expect(words(dialog())).toMatch(/do not match/i));
      expect(button('Export Keys').disabled).toBe(true);
      type(field<HTMLInputElement>('Confirm Passphrase *'), 'much too secret');
      await until(() => expect(button('Export Keys').disabled).toBe(false));
      button('Export Keys').click();
      await until(() => expect(words(dialog())).toContain('Export completed successfully!'));
      expect(sent(requests, EXPORT)).toEqual([{ passphrase: 'much too secret' }]);
      expect(saved).toHaveLength(1);
      expect(saved[0]!.name).toMatch(/^quilltap-api-keys-\d{4}-\d\d-\d\d\.json$/);
      expect(saved[0]!.blob.type).toBe('application/json');
      button('Close', dialog()!.querySelector('footer, .qt-dialog-footer') ?? dialog()!).click();
      await until(() => expect(dialog()).toBeNull());
    });

    it('keeps a passphrase being typed through a stray click (#854)', async () => {
      const { until } = await openExport({});
      type(field<HTMLInputElement>('Confirm Passphrase *'), 'much too');
      pressMouse(dialog()!.parentElement!);
      await until(() => expect(field<HTMLInputElement>('Confirm Passphrase *').value).toBe('much too'));
    });

    it('says why it failed, and starts afresh on Try Again', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const { until } = await openExport({ [EXPORT]: () => new Response('{"error":"The safe is jammed"}', { status: 500 }) });
      type(field<HTMLInputElement>('Passphrase *'), 'much too secret');
      type(field<HTMLInputElement>('Confirm Passphrase *'), 'much too secret');
      await until(() => expect(button('Export Keys').disabled).toBe(false));
      button('Export Keys').click();
      await until(() => expect(words(dialog())).toContain('The safe is jammed'));
      button('Try Again').click();
      await until(() => expect(field<HTMLInputElement>('Passphrase *').value).toBe(''));
    });
  });

  describe('importing keys', () => {
    const PREVIEW = 'POST /api/v1/api-keys?action=import-preview';
    const IMPORT = 'POST /api/v1/api-keys?action=import';
    const keys = [
      { provider: 'OPENAI', label: 'OpenAI key', keyPreview: '••••fake', isDuplicate: true },
      { provider: 'ANTHROPIC', label: 'New key', keyPreview: '••••fake', isDuplicate: false },
    ];
    async function chooseFile(content: string, routes: Record<string, RouteAnswer> = {}) {
      const bed = await open(routes);
      button('Import').click();
      await bed.until(() => expect(dialog()?.querySelector('input[type="file"]')).toBeTruthy());
      const input = dialog()!.querySelector<HTMLInputElement>('input[type="file"]')!;
      const file = Object.assign(new File([content], 'keys.json'), { text: async () => content });
      Object.defineProperty(input, 'files', { value: [file] });
      input.dispatchEvent(new Event('change'));
      return bed;
    }

    it('turns away a file that is not an export', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const { until } = await chooseFile('{"format":"laundry-list"}');
      await until(() => expect(words(dialog())).toContain('Invalid file format. Please select a Quilltap API keys export file.'));
    });

    it('reads the file, checks the passphrase, shows the keys and what to do with duplicates, and imports', async () => {
      const { until, requests, reads } = await chooseFile(JSON.stringify(FILE), {
        [PREVIEW]: { valid: true, signatureValid: false, keyCount: 2, keys, duplicateCount: 1 },
        [IMPORT]: { imported: 1, skipped: 0, replaced: 1, errors: [], associations: [{ profileName: 'Daily', keyLabel: 'New key' }] },
      });
      await until(() => expect(words(dialog())).toContain('keys.json'));
      expect(words(dialog())).toContain('• 2 keys');
      expect(button('Verify').disabled).toBe(true);
      type(field<HTMLInputElement>('Passphrase *'), 'much too secret');
      await until(() => expect(button('Verify').disabled).toBe(false));
      button('Verify').click();
      await until(() => expect(words(dialog())).toContain('Keys to import (2):'));
      expect(words(dialog())).toContain('The signature on this export file could not be verified');
      expect(words(dialog())).toContain('1 key already exists with the same provider and label.');
      dialog()!.querySelector<HTMLInputElement>('input[type="radio"][value="replace"]')!.click();
      const before = reads();
      button('Import 2 Keys').click();
      await until(() => expect(words(dialog())).toContain('Import completed successfully!'));
      expect(words(dialog())).toContain('1 key imported');
      expect(words(dialog())).toContain('1 key replaced');
      expect(words(dialog())).not.toContain('skipped');
      expect(sent(requests, IMPORT)).toEqual([{ file: FILE, passphrase: 'much too secret', duplicateHandling: 'replace' }]);
      expect(reads()).toBe(before + 1);
      expect(toasts()[0]?.message).toBe('Daily linked to API key "New key"');
      await new Promise((resolve) => setTimeout(resolve, 1600));
      await until(() => expect(dialog()).toBeNull());
    });

    it('keeps the passphrase step for a wrong passphrase, and Back returns to the file', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const { until } = await chooseFile(JSON.stringify(FILE), { [PREVIEW]: { valid: false, signatureValid: false, keyCount: 0, keys: [], duplicateCount: 0 } });
      await until(() => expect(words(dialog())).toContain('keys.json'));
      type(field<HTMLInputElement>('Passphrase *'), 'wrong one');
      await until(() => expect(button('Verify').disabled).toBe(false));
      button('Verify').click();
      await until(() => expect(words(dialog())).toContain('Invalid passphrase or corrupted file'));
      // The passphrase typed survives a stray click (#854).
      pressMouse(dialog()!.parentElement!);
      await until(() => expect(field<HTMLInputElement>('Passphrase *').value).toBe('wrong one'));
      button('Back').click();
      await until(() => expect(words(dialog())).toContain('Click to select file'));
      expect(hasButton('Verify')).toBe(false);
    });
  });
});
