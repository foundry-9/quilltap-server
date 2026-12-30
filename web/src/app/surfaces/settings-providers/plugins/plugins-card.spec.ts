import type { RecordedRequest, RouteAnswer } from '../../../testing/query-harness';
import { clearBody, pressKey, pressMouse } from '../../../testing/dom';
import { DialogService } from '../../../ui/dialog.service';
import { button, field, hasButton, mountSettings, type } from '../../settings/spec-harness';
import { byText } from '../../../testing/dom';
import { choose, dialog, sent, toasts, words } from '../spec-kit';
import { PluginsCard } from './plugins-card';

const NAME = 'qtap-plugin-demo';
const PLUGIN = { name: NAME, title: 'Demo Plugin', version: '1.0.0', enabled: true, capabilities: ['TOOL_PROVIDER'], path: '/plugins/demo', source: 'npm', packageName: NAME };
const UPGRADE = {
  packageName: NAME, currentVersion: '1.0.0', latestVersion: '1.1.0', isNonBreaking: true, pluginTitle: 'Demo Plugin', npmUrl: `https://www.npmjs.com/package/${NAME}`,
};
const LIST = '/api/v1/plugins';
const CHECK = '/api/v1/plugins?action=check-upgrades';
const INSTALL = 'POST /api/v1/plugins?action=install';
const UNINSTALL = 'POST /api/v1/plugins?action=uninstall';
const PUT = `PUT /api/v1/plugins/${NAME}`;
const refuse = (status: number, body: object) => () => new Response(JSON.stringify(body), { status });

describe('qt-plugins-card', () => {
  const confirm = vi.fn();
  beforeEach(() => void confirm.mockReset().mockResolvedValue(true));
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function open({
    plugin = {}, upgrades = [], failed = [], errors = [], routes = {},
  }: { plugin?: object; upgrades?: object[]; failed?: object[]; errors?: object[]; routes?: Record<string, RouteAnswer> } = {}) {
    let enabled = true;
    const bed = await mountSettings(PluginsCard, {
      routes: {
        [`GET ${LIST}`]: () => ({
          plugins: [{ ...PLUGIN, enabled, ...plugin }],
          stats: { total: 1, enabled: enabled ? 1 : 0, disabled: enabled ? 0 : 1, errors: errors.length },
          errors,
        }),
        [`GET ${CHECK}`]: { upgrades, failed, lastChecked: '2026-11-27T00:00:00Z' },
        [PUT]: (request: RecordedRequest) => {
          enabled = (request.body as { enabled: boolean }).enabled;
          return { success: true };
        },
        [INSTALL]: { message: 'Plugin installed successfully' },
        [UNINSTALL]: { message: 'Plugin uninstalled successfully' },
        ...routes,
      },
      providers: [{ provide: DialogService, useValue: { confirm } }],
    });
    await bed.until(() => expect(words()).toContain('Total Plugins'));
    const reads = (url: string) => bed.requests.filter((one) => one.method === 'GET' && one.url === url).length;
    return { ...bed, reads };
  }
  const toggle = () => document.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="Enable ${NAME}"]`)!;
  /** The figure under a label in the row of counts. */
  const figure = (label: string) => byText(label).nextElementSibling?.textContent?.trim();

  it('switches a plugin, without asking npm about upgrades again (#283)', async () => {
    const { until, reads, requests } = await open();
    await until(() => expect(reads(CHECK)).toBe(1));
    const before = reads(LIST);
    expect(toggle().getAttribute('aria-checked')).toBe('true');
    toggle().click();
    await until(() => expect(toggle().getAttribute('aria-checked')).toBe('false'));
    expect(sent(requests, PUT)).toEqual([{ enabled: false }]);
    expect(reads(LIST)).toBeGreaterThan(before);
    expect(reads(CHECK)).toBe(1);
    expect(toasts()).toContainEqual({ type: 'success', message: 'Plugin disabled successfully' });
    expect(figure('Disabled')).toBe('1');
  });

  it('says a switch is saved but not yet in effect when the server could not reload the plugins', async () => {
    const message = 'Your choice is saved, but the plugins could not be reloaded just now.';
    const { until } = await open({ routes: { [PUT]: () => new Response(JSON.stringify({ success: true, pending: true, message }), { status: 202 }) } });
    toggle().click();
    await until(() => expect(toasts()).toEqual([{ type: 'info', message }]));
  });

  it('shows an info toast with the server message when uninstall is pending reload (#1459)', async () => {
    const message = "The plugin's files are removed, but the plugins could not be reloaded just now. It stops running at the next load.";
    const { until } = await open({
      routes: {
        [UNINSTALL]: () => new Response(JSON.stringify({ success: true, pending: true, message }), { status: 202 }),
      },
    });
    button('Uninstall').click();
    await until(() => expect(toasts()).toEqual([{ type: 'info', message }]));
  });

  it('leaves the switch where it was when the server refuses', async () => {
    const { until } = await open({ routes: { [PUT]: refuse(500, { error: 'The fuse has blown' }) } });
    toggle().click();
    await until(() => expect(toasts()).toEqual([{ type: 'error', message: 'The fuse has blown' }]));
    await until(() => expect(toggle().disabled).toBe(false));
    expect(toggle().getAttribute('aria-checked')).toBe('true');
  });

  describe('Upgrades', () => {
    const view = async (options: Parameters<typeof open>[0]) => {
      const bed = await open(options);
      button(/^Upgrades/).click();
      await bed.until(() => expect(words()).toContain('Available Upgrades'));
      return bed;
    };

    it('upgrades to the version the check offered', async () => {
      const { until, requests } = await view({ upgrades: [UPGRADE] });
      await until(() => expect(hasButton('Upgrades (1)')).toBe(true));
      button('Upgrade').click();
      await until(() => expect(sent(requests, INSTALL)).toEqual([{ packageName: NAME, version: '1.1.0' }]));
      await until(() => expect(toasts()).toContainEqual({ type: 'success', message: 'Demo Plugin upgraded to v1.1.0' }));
    });

    it('asks before a breaking upgrade', async () => {
      const { until, requests } = await view({ upgrades: [{ ...UPGRADE, latestVersion: '2.0.0', isNonBreaking: false, changelogUrl: 'https://demo.test/changes' }] });
      await until(() => expect(words()).toContain('Breaking Changes Available'));
      button('Upgrade').click();
      await until(() => expect(words(dialog())).toContain('Confirm Plugin Upgrade'));
      expect(words(dialog())).toContain('v2.0.0');
      expect(dialog()!.querySelector('a[href="https://demo.test/changes"]')?.textContent).toContain('View Changelog');
      button('Cancel').click();
      await until(() => expect(dialog()).toBeNull());
      expect(sent(requests, INSTALL)).toHaveLength(0);
      button('Upgrade').click();
      await until(() => expect(dialog()).not.toBeNull());
      button('Upgrade Anyway').click();
      await until(() => expect(sent(requests, INSTALL)).toEqual([{ packageName: NAME, version: '2.0.0' }]));
      await until(() => expect(dialog()).toBeNull());
    });

    it('shows a version this Quilltap cannot run without offering or counting it (#577, #605)', async () => {
      const { until } = await view({ upgrades: [{ ...UPGRADE, latestVersion: '2.0.0', isNonBreaking: false, needsQuilltapVersion: '>=99.0.0' }] });
      await until(() => expect(words()).toContain('Needs a newer Quilltap (>=99.0.0)'));
      expect(button('Upgrade').disabled).toBe(true);
      expect(words()).not.toContain('Breaking Changes Available');
      expect(hasButton('Upgrades')).toBe(true);
    });

    it('shows a version built for an older plugin contract without offering it', async () => {
      const message = `${NAME} was built for an older Quilltap plugin contract.`;
      const { until } = await view({ upgrades: [{ ...UPGRADE, builtForOlderContract: message }] });
      await until(() => expect(words()).toContain(`${message} Until its author does, it cannot be installed.`));
      expect(button('Upgrade').disabled).toBe(true);
    });

    it('notes a newer version that needs a newer Quilltap beside the one it offers', async () => {
      const { until } = await view({ upgrades: [{ ...UPGRADE, newerNeedsQuilltap: { version: '1.2.0', needsQuilltapVersion: 'plugin contract 2' } }] });
      await until(() => expect(words()).toContain('Version 1.2.0 needs a newer Quilltap (plugin contract 2).'));
      expect(button('Upgrade').disabled).toBe(false);
    });

    it('says which plugin could not be checked, and not that all are up to date (#587)', async () => {
      const { until } = await view({ failed: [{ packageName: NAME, pluginTitle: 'Demo Plugin', currentVersion: '1.0.0', error: 'npm is at lunch' }] });
      await until(() => expect(words()).toContain('Demo Plugin (v1.0.0): npm is at lunch'));
      expect(words()).toContain(
        "npm would not answer for these, so whether a newer version waits for them is anyone's guess. Try Check for Updates again presently.",
      );
      expect(words()).not.toContain('All Plugins Up to Date');
    });

    it('says the check failed when it did, not that all are up to date, and asks again on request', async () => {
      const { until, reads } = await view({ routes: { [`GET ${CHECK}`]: refuse(500, { error: 'No' }) } });
      await until(() => expect(words()).toContain('The Update Check Went Astray'));
      expect(words()).not.toContain('All Plugins Up to Date');
      await until(() => expect(button('Check for Updates').disabled).toBe(false));
      const before = reads(CHECK);
      button('Check for Updates').click();
      await until(() => expect(reads(CHECK)).toBe(before + 1));
    });

    it('says all are up to date when every plugin was checked and none is newer', async () => {
      const { until } = await view({});
      await until(() => expect(words()).toContain('All Plugins Up to Date'));
      expect(words()).toContain('Last checked:');
    });
  });

  describe('a plugin that would not load', () => {
    it('gets its own card with the reason and an Uninstall button', async () => {
      const error = '@acme/qtap-plugin-old was built for an older Quilltap plugin contract.';
      await open({ errors: [{ name: '@acme--qtap-plugin-old', error, source: 'npm', packageName: '@acme/qtap-plugin-old' }] });
      expect(words()).toContain(error);
      expect(words()).toContain('Not loaded');
      expect([...document.querySelectorAll('button')].filter((one) => one.textContent?.trim() === 'Uninstall')).toHaveLength(2);
    });

    it('is shown as failed, with the reason, and counts among the errors (#586)', async () => {
      await open({ plugin: { loadErrors: ['the cogs are jammed'] } });
      expect(words()).toContain('the cogs are jammed');
      expect(words()).toContain('Failed to load');
      expect(figure('Errors')).toBe('1');
    });

    it('is not one that loaded', async () => {
      await open({ plugin: { loadErrors: [] } });
      expect(words()).not.toContain('Failed to load');
      expect(figure('Errors')).toBe('0');
    });

    it('shows a kept plugin on one card with its scan error, not twice (#1465)', async () => {
      const reason = 'Could not read manifest.json: EACCES';
      await open({
        plugin: { name: 'qtap-plugin-moss', title: 'Moss Plugin', packageName: 'qtap-plugin-moss' },
        errors: [{ name: 'qtap-plugin-moss', error: reason, source: 'npm', packageName: 'qtap-plugin-moss' }],
      });
      const list = document.querySelector('qt-installed-plugins')!;
      const cards = [...list.querySelectorAll('qt-settings-card')].filter((card) =>
        card.textContent?.includes('qtap-plugin-moss'),
      );
      expect(cards).toHaveLength(1);
      expect(cards[0]!.textContent).toContain(reason);
      expect(words(list)).not.toContain('Not loaded');
      expect(figure('Errors')).toBe('1');
    });

    it('matches a kept scoped plugin by packageName so it appears on one card (#1465)', async () => {
      const reason = 'Could not read plugin folder: EACCES';
      await open({
        plugin: { name: '@acme/qtap-plugin-fern', title: 'Fern Plugin', packageName: '@acme/qtap-plugin-fern' },
        errors: [{ name: '@acme--qtap-plugin-fern', error: reason, source: 'npm', packageName: '@acme/qtap-plugin-fern' }],
      });
      const list = document.querySelector('qt-installed-plugins')!;
      const cards = [...list.querySelectorAll('qt-settings-card')].filter((card) =>
        card.textContent?.includes('@acme/qtap-plugin-fern'),
      );
      expect(cards).toHaveLength(1);
      expect(cards[0]!.textContent).toContain(reason);
      expect(words(list)).not.toContain('Not loaded');
      expect(figure('Errors')).toBe('1');
    });

    it('still draws a Not loaded card for an error belonging to no loaded plugin (#1465)', async () => {
      const reason = 'Could not read manifest.json: EACCES';
      await open({
        errors: [{ name: 'qtap-plugin-ghost', error: reason, source: 'npm', packageName: 'qtap-plugin-ghost' }],
      });
      const list = document.querySelector('qt-installed-plugins')!;
      const ghostCards = [...list.querySelectorAll('qt-settings-card')].filter((card) =>
        card.textContent?.includes('qtap-plugin-ghost'),
      );
      expect(ghostCards).toHaveLength(1);
      expect(ghostCards[0]!.textContent).toContain('Not loaded');
      expect(ghostCards[0]!.textContent).toContain(reason);
    });
  });

  it('uninstalls only once the red button is pressed (#613)', async () => {
    confirm.mockResolvedValueOnce(false);
    const { until, requests } = await open();
    button('Uninstall').click();
    await until(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(confirm.mock.calls[0]![0]).toMatchObject({ confirmLabel: 'Uninstall plugin', tone: 'danger' });
    expect(confirm.mock.calls[0]![0].body).toContain('Send Demo Plugin packing?');
    expect(sent(requests, UNINSTALL)).toHaveLength(0);
    button('Uninstall').click();
    await until(() => expect(sent(requests, UNINSTALL)).toEqual([{ packageName: NAME }]));
  });

  it('says a plugin loads when installed, and asks for no restart (#573)', async () => {
    await open();
    expect(words()).toContain('A plugin goes to work the moment it is installed');
    expect(words()).not.toMatch(/restart/i);
  });

  describe('Browse npm', () => {
    const GEARBOX = { name: 'qtap-plugin-gearbox', version: '1.2.0', description: 'Gears', author: 'A. Cog', keywords: ['gears'], updated: '', score: 1 };
    const SEARCH = 'POST /api/v1/plugins?action=search';

    async function install(answer: RouteAnswer) {
      const bed = await open({ routes: { [SEARCH]: { results: [GEARBOX, { ...GEARBOX, name: NAME }] }, [INSTALL]: answer } });
      button('Browse npm').click();
      await bed.until(() => expect(words()).toContain('Search for Plugins'));
      expect(words()).toContain('plugins start with "qtap-plugin-".');
      type(document.querySelector<HTMLInputElement>('[aria-label="Search npm plugins"]')!, ' gears ');
      button('Search').click();
      await bed.until(() => expect(words()).toContain('by A. Cog'));
      expect(sent(bed.requests, SEARCH)).toEqual([{ query: 'gears', type: 'all' }]);
      // The one already here is badged, not offered.
      expect([...document.querySelectorAll('button')].filter((one) => one.textContent?.trim() === 'Install')).toHaveLength(1);
      button('Install').click();
      return bed;
    }

    it('installs, then shows what is installed', async () => {
      const { until, requests } = await install({ message: 'In it goes' });
      await until(() => expect(toasts()).toContainEqual({ type: 'success', message: 'In it goes' }));
      expect(sent(requests, INSTALL)).toEqual([{ packageName: 'qtap-plugin-gearbox' }]);
      await until(() => expect(words()).toContain('Plugin Management'));
    });

    it('says, in its own words, that a would-be downgrade was declined (#576)', async () => {
      const { until } = await install(
        refuse(409, { error: 'x', details: { code: 'WOULD_DOWNGRADE', installedVersion: '1.3.0', newestVersion: '1.2.0' } }),
      );
      await until(() => expect(toasts()).toHaveLength(1));
      expect(toasts()[0]!.message).toBe(
        'qtap-plugin-gearbox 1.3.0 already graces the shelf, a newer edition than 1.2.0, the finest this establishment can run. ' +
          'The House declines to step backwards unbidden, and not a cog was disturbed.',
      );
    });

    it('says nothing changed when the installed version already is the newest', async () => {
      const { until } = await install({ success: true, unchanged: true, plugin: { name: 'qtap-plugin-gearbox', version: '1.2.0' } });
      await until(() =>
        expect(toasts()).toEqual([
          { type: 'info', message: 'qtap-plugin-gearbox 1.2.0 is already on the shelf, and no fresher edition fit for this establishment exists. Not a cog was turned.' },
        ]),
      );
    });

    it('keeps the server’s message for any other refusal', async () => {
      const { until } = await install(refuse(400, { error: 'Kept version 1.0.0: boom' }));
      await until(() => expect(toasts()).toEqual([{ type: 'error', message: 'Kept version 1.0.0: boom' }]));
    });
  });

  describe('a plugin’s settings', () => {
    const CONFIG = `GET /api/v1/plugins/${NAME}?action=get-config`;
    const SET = `POST /api/v1/plugins/${NAME}?action=set-config`;
    const configSchema = [
      { key: 'greeting', label: 'Greeting', type: 'text', required: true, description: 'What to say' },
      { key: 'limit', label: 'Limit', type: 'number', default: 5, min: 1, max: 9 },
      { key: 'polite', label: 'Polite', type: 'boolean', default: true, description: 'Mind the manners' },
      { key: 'mood', label: 'Mood', type: 'select', default: 'gay', options: [{ value: 'gay', label: 'Gay' }, { value: 'grim', label: 'Grim' }] },
      { key: 'notes', label: 'Notes', type: 'textarea' },
    ];
    async function settings(routes: Record<string, RouteAnswer>) {
      const bed = await open({ plugin: { hasConfigSchema: true }, routes });
      button('Settings').click();
      await bed.until(() => expect(words(dialog())).toContain('Demo Plugin Settings'));
      return bed;
    }

    it('draws the schema with stored values over its defaults, and saves only what is stored or changed', async () => {
      let config: object = { greeting: 'Good evening' };
      const { until, requests } = await settings({
        [CONFIG]: () => ({ configSchema, config }),
        [SET]: (request: RecordedRequest) => {
          config = (request.body as { config: object }).config;
          return { success: true };
        },
      });
      await until(() => expect(document.querySelector<HTMLInputElement>('#greeting')?.value).toBe('Good evening'));
      expect(field<HTMLInputElement>('Limit').value).toBe('5');
      expect(field<HTMLInputElement>('Limit').max).toBe('9');
      expect(field<HTMLSelectElement>('Mood').value).toBe('gay');
      expect(field<HTMLInputElement>('Mind the manners').checked).toBe(true);
      choose('Mood', 'grim');
      field('Mind the manners').click();
      type(field<HTMLTextAreaElement>('Notes'), 'None');
      button('Save').click();
      await until(() => expect(sent(requests, SET)).toEqual([{ config: { greeting: 'Good evening', mood: 'grim', polite: false, notes: 'None' } }]));
      await until(() => expect(dialog()).toBeNull());
      expect(toasts()).toContainEqual({ type: 'success', message: 'Configuration saved successfully' });
      button('Settings').click();
      await until(() => expect(field<HTMLSelectElement>('Mood').value).toBe('grim'));
    });

    it('says so when there is nothing to set, and when the settings cannot be read', async () => {
      const { until } = await settings({ [CONFIG]: { configSchema: [], config: {} } });
      await until(() => expect(words(dialog())).toContain('This plugin has no configurable settings.'));
      clearBody();
      const again = await settings({ [CONFIG]: refuse(500, { error: 'The drawer is stuck' }) });
      await again.until(() => expect(words(dialog())).toContain('The drawer is stuck'));
      expect(words(dialog())).not.toContain('Request to');
    });

    it('guards a setting changed and not saved', async () => {
      const { until } = await settings({ [CONFIG]: { configSchema, config: {} } });
      await until(() => expect(document.querySelector('#greeting')).not.toBeNull());
      type(document.querySelector<HTMLInputElement>('#greeting')!, 'Good morrow');
      pressMouse(dialog()!.parentElement!);
      await until(() => expect(document.querySelector<HTMLInputElement>('#greeting')?.value).toBe('Good morrow'));
      expect(confirm).not.toHaveBeenCalled();
      pressKey('Escape', dialog()!);
      await until(() => expect(dialog()).toBeNull());
      expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ confirmLabel: 'Discard changes' }));
    });

    it('keeps the form open over a refused save', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const { until } = await settings({ [CONFIG]: { configSchema, config: {} }, [SET]: refuse(400, { error: 'Not on a Sunday' }) });
      await until(() => expect(document.querySelector('#greeting')).not.toBeNull());
      button('Save').click();
      await until(() => expect(words(dialog())).toContain('Not on a Sunday'));
    });
  });
});
