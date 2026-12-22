import type { InstanceLockConflict } from '@/lib/startup/startup-stops.types';

import { clearBody, mount } from '../testing/dom';
import { jsonResponse, routedFetch } from '../testing/query-harness';
import { InstanceLockGate } from './instance-lock-gate';

const HELD: InstanceLockConflict = {
  kind: 'held',
  message: 'Another instance holds the lock',
  pid: 4242,
  hostname: 'orrery.local',
  environment: 'docker',
  startedAt: '2026-03-04T05:06:07.000Z',
  lockPath: '/data/quilltap.lock',
};

function conflict(change: Partial<InstanceLockConflict>): InstanceLockConflict {
  return Object.assign({}, HELD, change);
}

describe('qt-instance-lock-gate', () => {
  function render(lockConflict: InstanceLockConflict | null) {
    vi.stubGlobal(
      'fetch',
      routedFetch({
        'GET /api/health': () => (lockConflict ? jsonResponse({ lockConflict }, 409) : { status: 'ok' }),
      }).fetchImpl,
    );
    return mount(InstanceLockGate);
  }

  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
  });

  it('shows nothing when no lock stopped start-up', async () => {
    const { fixture, element } = render(null);

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.querySelector('h1')).toBeNull();
    });
    expect(element.textContent?.trim()).toBe('');
  });

  it('names the holder of a held lock and how to get the database back', async () => {
    const { fixture, element } = render(HELD);

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.querySelector('h1')?.textContent?.trim()).toBe('Database In Use');
    });
    const text = element.textContent?.replace(/\s+/g, ' ') ?? '';
    expect(text).toContain(
      'Another Quilltap instance is already using this database. Running two instances against the same data can cause corruption.',
    );
    // The padlock React writes as the entity `&#x1F512;`.
    expect(text).toContain('\u{1F512}');
    expect(text).toContain('Held by: a Docker container');
    expect(text).toContain('PID: 4242');
    expect(text).toContain('Host: orrery.local');
    expect(text).toContain(`Since: ${new Date(HELD.startedAt).toLocaleString()}`);
    expect(text).toContain('To resolve this:');
    expect(text).toContain('Stop the other Quilltap instance, then restart this one.');
    expect([...element.querySelectorAll('code')].map((code) => code.textContent?.trim())).toEqual([
      'npx quilltap lock status',
      'npx quilltap lock override --write',
    ]);
    expect(text).toContain(
      'Once the way is clear, restart Quilltap; this page will bow out of its own accord the moment the server answers.',
    );
    expect(element.querySelector('.qt-pretheme-bg')?.className).toContain('fixed inset-0');
  });

  it('words the holder by where it runs', async () => {
    const { fixture, element } = render(conflict({ environment: 'electron' }));
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.textContent).toContain('Held by: the Electron app');
    });
  });

  it('calls any other holder a local server', async () => {
    const { fixture, element } = render(conflict({ environment: 'local' }));
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.textContent).toContain('Held by: a local server');
    });
  });

  it('shows the server’s account of a lock file it could not read, and no holder', async () => {
    const { fixture, element } = render(
      conflict({ kind: 'unreadable', message: 'EACCES: permission denied, open quilltap.lock' }),
    );

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.querySelector('h1')?.textContent?.trim()).toBe('A Lock That Will Not Be Read');
    });
    const text = element.textContent?.replace(/\s+/g, ' ') ?? '';
    expect(text).toContain(
      'Quilltap found its lock file but could not read it, and so cannot tell whether another instance is using this database. Being a cautious sort, it declines to open the database on a guess.',
    );
    expect(text).toContain('What the server found:');
    expect(text).toContain('EACCES: permission denied, open quilltap.lock');
    expect(text).toContain('Make the lock file readable by the account Quilltap runs as');
    expect(text).toContain('The command-line clean-up will not remove a file it cannot read.');
    expect(text).not.toContain('PID:');
    expect(element.querySelectorAll('li')).toHaveLength(2);
  });

  it('asks for patience over a lock file still being written', async () => {
    const { fixture, element } = render(conflict({ kind: 'incomplete', message: 'The lock file is empty' }));

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.querySelector('h1')?.textContent?.trim()).toBe('A Lock Still Being Written');
    });
    const text = element.textContent?.replace(/\s+/g, ' ') ?? '';
    expect(text).toContain(
      'Quilltap found a lock file that is only half written and was set down moments ago. Another Quilltap may be filling it in at this very instant, and barging in would be frightfully poor form.',
    );
    expect(text).toContain('The lock file is empty');
    expect(text).toContain(
      'Wait a few seconds and restart Quilltap. Should the file prove to be the leftover of a crash rather than a work in progress, it is claimed on that next start.',
    );
    expect(element.querySelectorAll('li')).toHaveLength(1);
  });
});
