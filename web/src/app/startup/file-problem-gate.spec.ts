import type { StartupFileProblem } from '@/lib/startup/startup-stops.types';
import { clearBody, mount } from '../testing/dom';
import { jsonResponse, routedFetch } from '../testing/query-harness';
import { FileProblemGate } from './file-problem-gate';

const MISSING: StartupFileProblem = {
  file: 'mount-index',
  cause: 'missing',
  fileName: 'quilltap-mount-index.db',
  folder: '/srv/quilltap/data',
};

describe('qt-file-problem-gate', () => {
  function render(fileProblem: StartupFileProblem | null) {
    vi.stubGlobal(
      'fetch',
      routedFetch({
        'GET /api/health': () => (fileProblem ? jsonResponse({ fileProblem }, 409) : { status: 'ok' }),
      }).fetchImpl,
    );
    return mount(FileProblemGate);
  }

  async function textOf(fileProblem: StartupFileProblem): Promise<string> {
    const { fixture, element } = render(fileProblem);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.querySelector('h1')?.textContent).toBe('The Archive Has Gone Missing');
      // The health check is shared, so the answer before this one may show first.
      expect(element.textContent).toContain(fileProblem.cause === 'missing' ? 'Missing file:' : 'Empty file:');
    });
    expect(element.querySelector('.qt-pretheme-bg')?.className).toContain('fixed inset-0');
    return element.textContent?.replace(/\s+/g, ' ') ?? '';
  }

  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
  });

  it('shows nothing when no file is missing', async () => {
    const { fixture, element } = render(null);

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.querySelector('h1')).toBeNull();
    });
    expect(element.textContent?.trim()).toBe('');
  });

  it('names the missing file and its folder, and says to put it back or restore a backup', async () => {
    const text = await textOf(MISSING);

    expect(text).toContain('Missing file: quilltap-mount-index.db');
    expect(text).toContain('It belongs in: /srv/quilltap/data');
    expect(text).toContain('It has made nothing and altered nothing.');
    expect(text).toContain('put it back in the folder above');
    expect(text).toContain('restore a backup');
    expect(text).toContain('it comes home with any -journal, -wal and -shm files of its own');
    expect(text).toContain('first remove any file of the old name that ends in -journal, -wal or -shm');
    expect(text).not.toContain('Move the file that is there now');
  });

  it('says to keep the empty file aside before the original goes back', async () => {
    const text = await textOf({ ...MISSING, cause: 'empty' });

    expect(text).toContain('Empty file: quilltap-mount-index.db');
    expect(text).toContain('Move the file that is there now to some other folder, with any beside it that ends in -journal, -wal or -shm. Keep them');
    expect(text).toContain('put it back in the folder above');
  });
});
