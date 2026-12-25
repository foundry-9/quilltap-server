import { clearBody } from '../../../testing/dom';
import type { RouteAnswer } from '../../../testing/query-harness';
import { button, field, hasButton, mountSettings, type } from '../../settings/spec-harness';
import { sent } from '../spec-kit';
import { PluginConfigModal } from './plugin-config-modal';

const NAME = 'qtap-plugin-demo';
const SET = `POST /api/v1/plugins/${NAME}?action=set-config`;

const SCHEMA = [
  { key: 'servers', label: 'Servers', type: 'textarea', secret: true },
  { key: 'address', label: 'Address', type: 'url', secret: true },
  { key: 'word', label: 'Password', type: 'password' },
  { key: 'notes', label: 'Notes', type: 'textarea' },
];
const CONFIG = { servers: '[{"name":"attic"}]', address: 'https://attic.test/x', word: 'swordfish', notes: 'Plain.' };

async function open(config: object = CONFIG) {
  const routes: Record<string, RouteAnswer> = {
    [`GET /api/v1/plugins/${NAME}?action=get-config`]: { configSchema: SCHEMA, config },
    [SET]: {},
  };
  const bed = await mountSettings(PluginConfigModal, { inputs: { pluginName: NAME, pluginTitle: 'Demo' }, routes });
  await bed.until(() => expect(field('Notes')).toBeTruthy());
  return bed;
}

describe('qt-plugin-config-modal: a field the manifest marks as secret', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('is masked, whatever its type; the others are not', async () => {
    await open();
    for (const label of ['Servers', 'Address', 'Password']) expect(field<HTMLInputElement>(label).type, label).toBe('password');
    expect(document.body.innerHTML).not.toContain('attic');
    expect([...document.querySelectorAll('textarea')].map((area) => area.value)).toEqual(['Plain.']);
    expect(hasButton('Show Notes')).toBe(false);
  });

  it('is shown by its own Show control, and masked again', async () => {
    const { until } = await open();
    button('Show Servers').click();
    await until(() => expect(field<HTMLTextAreaElement>('Servers').value).toBe(CONFIG.servers));
    expect(field<HTMLInputElement>('Address').type).toBe('password');
    button('Show Password').click();
    await until(() => expect(field<HTMLInputElement>('Password').type).toBe('text'));
    button('Hide Servers').click();
    await until(() => expect(field<HTMLInputElement>('Servers').type).toBe('password'));
  });

  it('is saved as it was when it was never shown, and as edited when it was', async () => {
    const { until, requests } = await open();
    type(field<HTMLTextAreaElement>('Notes'), 'Plainer.');
    button('Save').click();
    await until(() => expect(sent(requests, SET)).toEqual([{ config: { ...CONFIG, notes: 'Plainer.' } }]));
  });

  it('with nothing stored is open to type in', async () => {
    const { until } = await open({});
    expect(field('Servers').tagName).toBe('TEXTAREA');
    type(field<HTMLTextAreaElement>('Servers'), '[]');
    await until(() => expect(field<HTMLTextAreaElement>('Servers').value).toBe('[]'));
  });
});
