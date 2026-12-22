import { clearBody, mount } from '../testing/dom';
import { jsonResponse, routedFetch } from '../testing/query-harness';
import { VersionGuardGate } from './version-guard-gate';

const BLOCK = { currentVersion: '5.0.0', highestVersion: '5.2.1' };

describe('qt-version-guard-gate', () => {
  function render(versionBlock: typeof BLOCK | null) {
    vi.stubGlobal(
      'fetch',
      routedFetch({
        'GET /api/health': () => (versionBlock ? jsonResponse({ versionBlock }, 409) : { status: 'ok' }),
      }).fetchImpl,
    );
    return mount(VersionGuardGate);
  }

  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
  });

  it('shows nothing when this Quilltap is new enough', async () => {
    const { fixture, element } = render(null);

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.querySelector('h1')).toBeNull();
    });
    expect(element.textContent?.trim()).toBe('');
  });

  it('says which versions disagree and how to set things right', async () => {
    const { fixture, element } = render(BLOCK);

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.querySelector('h1')?.textContent?.trim()).toBe('A Most Regrettable Anachronism');
    });
    const text = element.textContent?.replace(/\s+/g, ' ') ?? '';
    expect(text).toContain(
      'This edition of Quilltap (v5.0.0) finds itself rather outpaced by progress. The database has already been attended to by a more advanced version (v5.2.1), and permitting this older model to tinker with the works would be, to put it delicately, catastrophic.',
    );
    // The warning sign React writes as the entities `&#x26A0;&#xFE0F;`.
    expect(text).toContain('\u26A0\uFE0F');
    expect(text).toContain('Running version: 5.0.0');
    expect(text).toContain('Database version: 5.2.1');
    expect(text).toContain('To set things right:');
    expect(text).toContain('Upgrade to Quilltap v5.2.1 or newer. This is by far the most civilised course of action.');
    expect(text).toContain('three database files of the same vintage from data/backups/, or restore a Backup & Restore download');
    expect(text).toContain(
      `npx quilltap db sql "UPDATE instance_settings SET value = '5.0.0' WHERE key = 'highest_app_version';" --write`,
    );
    expect(text).toContain(
      'For an instance outside the usual place, add --instance <name> or --data-dir <path>. Then start Quilltap again.',
    );
    expect(text).toContain('This page will dismiss automatically should the situation resolve itself.');
    expect(element.querySelector('strong')?.textContent).toBe('v5.2.1');
    expect(element.querySelector('.qt-pretheme-bg')?.className).toContain('fixed inset-0');
  });
});
