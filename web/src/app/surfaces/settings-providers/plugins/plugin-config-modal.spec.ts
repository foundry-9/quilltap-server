import { STORED_SECRET_PLACEHOLDER as STORED } from '@/lib/plugins/stored-secret';
import { queryKeys } from '@/lib/query/keys';

import { clearBody } from '../../../testing/dom';
import type { RouteAnswer } from '../../../testing/query-harness';
import { button, field, hasButton, mountSettings, type } from '../../settings/spec-harness';
import { sent } from '../spec-kit';
import { PluginConfigModal } from './plugin-config-modal';

const NAME = 'qtap-plugin-demo';
const GET = `GET /api/v1/plugins/${NAME}?action=get-config`;
const SET = `POST /api/v1/plugins/${NAME}?action=set-config`;

const SCHEMA = [
  { key: 'servers', label: 'Servers', type: 'textarea', secret: true, default: '[]' },
  { key: 'address', label: 'Address', type: 'url', secret: true },
  { key: 'word', label: 'Password', type: 'password' },
  { key: 'notes', label: 'Notes', type: 'textarea' },
];
/** What the route answers when all three secrets are stored: a placeholder for each, never the value. */
const CONFIG = { servers: STORED, address: STORED, word: STORED, notes: 'Plain.' };

async function open(config: object = CONFIG, routes: Record<string, RouteAnswer> = {}) {
  const bed = await mountSettings(PluginConfigModal, {
    inputs: { pluginName: NAME, pluginTitle: 'Demo' },
    routes: { [GET]: { configSchema: SCHEMA, config }, [SET]: { config }, ...routes },
  });
  await bed.until(() => expect(field('Notes')).toBeTruthy());
  return bed;
}

describe('qt-plugin-config-modal: a field the manifest marks as secret', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('is drawn sealed once it is stored, whatever its type, with Replace and no Show', async () => {
    await open();
    for (const label of ['Servers', 'Address', 'Password']) {
      const box = field<HTMLInputElement>(label);
      expect(box.type, label).toBe('password');
      expect(box.readOnly, label).toBe(true);
      expect(hasButton(`Replace ${label}`), label).toBe(true);
      expect(hasButton(`Show ${label}`), label).toBe(false);
    }
    expect(document.body.innerHTML).not.toContain(STORED);
    expect([...document.querySelectorAll('textarea')].map((area) => area.value)).toEqual(['Plain.']);
    expect(hasButton('Replace Notes')).toBe(false);
    expect(hasButton('Show Notes')).toBe(false);
  });

  it('left alone, goes back as the placeholder, so what is stored stands', async () => {
    const { until, requests } = await open();
    type(field<HTMLTextAreaElement>('Notes'), 'Plainer.');
    button('Save').click();
    await until(() => expect(sent(requests, SET)).toEqual([{ config: { ...CONFIG, notes: 'Plainer.' } }]));
  });

  it('is replaced in a box that masks the new value as it is typed, and has the focus', async () => {
    const { until, requests } = await open();
    button('Replace Password').click();
    await until(() => expect(field<HTMLInputElement>('Password').readOnly).toBe(false));
    const box = field<HTMLInputElement>('Password');
    expect(box.type).toBe('password');
    expect(box.value).toBe('');
    await until(() => expect(document.activeElement).toBe(box));

    type(box, 'tench');
    button('Show Password').click();
    await until(() => expect(field<HTMLInputElement>('Password').type).toBe('text'));
    button('Hide Password').click();
    await until(() => expect(field<HTMLInputElement>('Password').type).toBe('password'));

    button('Save').click();
    await until(() => expect(sent(requests, SET)).toEqual([{ config: { ...CONFIG, word: 'tench' } }]));
  });

  it('opens a larger box at the default, and Keep Stored seals it again with nothing changed', async () => {
    const { until, requests } = await open();
    button('Replace Servers').click();
    await until(() => expect(field('Servers').tagName).toBe('TEXTAREA'));
    expect(field<HTMLTextAreaElement>('Servers').value).toBe('[]');
    type(field<HTMLTextAreaElement>('Servers'), '[{"name":"attic"}]');
    await until(() => expect(hasButton('Keep the stored Servers')).toBe(true));

    button('Keep the stored Servers').click();
    await until(() => expect(field<HTMLInputElement>('Servers').readOnly).toBe(true));
    expect(hasButton('Replace Servers')).toBe(true);
    expect(document.body.innerHTML).not.toContain('attic');

    button('Save').click();
    await until(() => expect(sent(requests, SET)).toEqual([{ config: CONFIG }]));
  });

  it('typed and saved, is not kept on the page: the cache takes the answer, not the draft', async () => {
    // The first read answers; a later one fails, so the cache keeps what the save put there.
    let reads = 0;
    const { until, requests, client } = await open(CONFIG, {
      [GET]: () => (reads++ === 0 ? { configSchema: SCHEMA, config: CONFIG } : new Response('{}', { status: 500 })),
    });
    button('Replace Password').click();
    await until(() => expect(field<HTMLInputElement>('Password').readOnly).toBe(false));
    type(field<HTMLInputElement>('Password'), 'tench');
    button('Save').click();
    await until(() => expect(sent(requests, SET)).toHaveLength(1));

    await until(() => expect(reads).toBeGreaterThan(1));
    const cached = client.getQueryData<{ config: Record<string, unknown> }>(queryKeys.plugins.config(NAME));
    expect(cached?.config).toEqual(CONFIG);
    expect(JSON.stringify(cached)).not.toContain('tench');
  });

  it('with nothing stored is open to type in, and can be hidden and shown as it is typed', async () => {
    const { until } = await open({ servers: '[]' });
    expect(field('Servers').tagName).toBe('TEXTAREA');
    expect(field<HTMLTextAreaElement>('Servers').value).toBe('[]');
    expect(hasButton('Replace Servers')).toBe(false);
    expect(field<HTMLInputElement>('Password').type).toBe('password');
    expect(field<HTMLInputElement>('Password').readOnly).toBe(false);

    type(field<HTMLTextAreaElement>('Servers'), '[{"name":"attic"}]');
    button('Hide Servers').click();
    await until(() => expect(field<HTMLInputElement>('Servers').type).toBe('password'));
    expect(document.body.innerHTML).not.toContain('attic');
    button('Show Servers').click();
    await until(() => expect(field<HTMLTextAreaElement>('Servers').value).toBe('[{"name":"attic"}]'));
  });
});
