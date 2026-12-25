import { TestBed, type ComponentFixture } from '@angular/core/testing';
import type { QueryClient } from '@tanstack/angular-query';

import { queryKeys } from '@/lib/query/keys';

import { version } from '../../../../package.json';
import { clearBody, mount } from '../testing/dom';
import {
  configureQueryTestBed,
  createTestQueryClient,
  jsonResponse,
  routedFetch,
  type RecordedRequest,
  type RouteAnswer,
} from '../testing/query-harness';
import { ToastService } from '../ui/toast.service';
import { Footer } from './footer';

const DATA_DIR = 'GET /api/v1/system/data-dir';

type BridgeWindow = { quilltap?: unknown };

describe('qt-footer', () => {
  let queryClient: QueryClient;
  let fixture: ComponentFixture<Footer>;
  let requests: RecordedRequest[];
  let writeText: ReturnType<typeof vi.fn<(text: string) => Promise<void>>>;

  const footer = () => document.querySelector<HTMLElement>('footer.qt-footer') as HTMLElement;
  const versionText = () => footer().querySelector('.qt-footer-container > span')?.textContent;
  const pathButton = () => footer().querySelector<HTMLButtonElement>('button.qt-footer-path');
  const toasts = () => TestBed.inject(ToastService).toasts();

  /** Mount the footer and wait for the data directory's answer to be drawn. */
  const start = async (answer: RouteAnswer) => {
    const routed = routedFetch({ [DATA_DIR]: answer });
    requests = routed.requests;
    vi.stubGlobal('fetch', routed.fetchImpl);
    queryClient = createTestQueryClient();
    configureQueryTestBed(queryClient);
    fixture = mount(Footer).fixture;
    await vi.waitFor(() => {
      fixture.detectChanges();
      const state = queryClient.getQueryState(queryKeys.system.dataDir);
      expect(state?.status === 'success' || state?.status === 'error').toBe(true);
    });
    fixture.detectChanges();
  };

  beforeEach(() => {
    writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { userAgent: 'spec', platform: '', clipboard: { writeText } });
  });

  afterEach(() => {
    fixture?.destroy();
    queryClient?.clear();
    clearBody();
    delete (window as BridgeWindow).quilltap;
    delete (document as { execCommand?: unknown }).execCommand;
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe('the version', () => {
    it('is the app’s own, alone, until the server has said how it is run', () => {
      // A request that never answers.
      vi.stubGlobal('fetch', () => new Promise<Response>(() => {}));
      queryClient = createTestQueryClient();
      configureQueryTestBed(queryClient);
      fixture = mount(Footer).fixture;
      expect(versionText()).toBe(`v${version}`);
      expect(pathButton()).toBeNull();
    });

    it('asks the data-directory route once, under the key the Data Directory card shares', async () => {
      await start({ isDocker: false, isElectronShell: false });
      expect(requests.map((request) => `${request.method} ${request.url}`)).toEqual([DATA_DIR]);
      expect(requests[0]?.signal).toBeInstanceOf(AbortSignal);
      expect(queryClient.getQueryData(queryKeys.system.dataDir)).toEqual({ isDocker: false, isElectronShell: false });
    });

    it('says “local” for a server run by hand', async () => {
      await start({ isDocker: false, isElectronShell: false });
      expect(versionText()).toBe(`v${version} (local)`);
    });

    it('says “Docker” in a container', async () => {
      await start({ isDocker: true });
      expect(versionText()).toBe(`v${version} (Docker)`);
    });

    it('says “Electron”, with the shell’s version, under the desktop shell', async () => {
      await start({ isElectronShell: true, shellVersion: '4.2.0' });
      expect(versionText()).toBe(`v${version} (Electron) shell v4.2.0`);
    });

    it('says “Electron+Docker” when the shell runs the server in a container', async () => {
      await start({ isDocker: true, isElectronShell: true, shellVersion: '4.2.0' });
      expect(versionText()).toBe(`v${version} (Electron+Docker) shell v4.2.0`);
    });

    it('leaves the shell’s version out when there is none, or no shell', async () => {
      await start({ isElectronShell: true });
      expect(versionText()).toBe(`v${version} (Electron)`);

      fixture.destroy();
      clearBody();
      await start({ isDocker: true, shellVersion: '4.2.0' });
      expect(versionText()).toBe(`v${version} (Docker)`);
    });

    it('falls back to “local” when the route fails', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      await start(jsonResponse({ error: 'The house is in disarray' }, 500));
      expect(versionText()).toBe(`v${version} (local)`);
      expect(pathButton()).toBeNull();
    });
  });

  describe('the data directory’s path', () => {
    it('is not drawn when the server names none', async () => {
      await start({ isDocker: false, hostPath: '' });
      expect(pathButton()).toBeNull();
    });

    it('is a button showing the path, which offers to copy it in a browser', async () => {
      await start({ hostPath: '/home/ottoline/.quilltap' });
      expect(pathButton()?.textContent?.trim()).toBe('/home/ottoline/.quilltap');
      expect(pathButton()?.getAttribute('type')).toBe('button');
      expect(pathButton()?.getAttribute('title')).toBe('Click to copy path');
    });

    it('copies the path and says so', async () => {
      await start({ hostPath: '/home/ottoline/.quilltap' });
      pathButton()?.click();
      await vi.waitFor(() => expect(toasts()).toHaveLength(1));
      expect(writeText).toHaveBeenCalledWith('/home/ottoline/.quilltap');
      expect(toasts()[0]).toMatchObject({ message: 'Path copied to clipboard', type: 'success' });
    });

    it('copies a path a shell would split in quotes', async () => {
      await start({ hostPath: '/Users/ottoline/Library/Application Support/Quilltap' });
      pathButton()?.click();
      await vi.waitFor(() => expect(toasts()).toHaveLength(1));
      expect(writeText).toHaveBeenCalledWith('"/Users/ottoline/Library/Application Support/Quilltap"');
    });

    it('says nothing when the copy fails', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      writeText.mockRejectedValue(new Error('not allowed'));
      (document as { execCommand?: unknown }).execCommand = vi.fn(() => false);
      await start({ hostPath: '/home/ottoline/.quilltap' });
      pathButton()?.click();
      await vi.waitFor(() => expect(writeText).toHaveBeenCalled());
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(toasts()).toEqual([]);
    });

    it('opens the folder in the file browser under the desktop shell, and copies nothing', async () => {
      const openPath = vi.fn(async () => {});
      (window as BridgeWindow).quilltap = { openPath };
      await start({ isElectronShell: true, hostPath: '/home/ottoline/.quilltap' });
      expect(pathButton()?.getAttribute('title')).toBe('Open in file browser');

      pathButton()?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(openPath).toHaveBeenCalledWith('/home/ottoline/.quilltap');
      expect(writeText).not.toHaveBeenCalled();
      expect(toasts()).toEqual([]);
    });

    it('hands the shell the path as it is, unquoted', async () => {
      const openPath = vi.fn(async () => {});
      (window as BridgeWindow).quilltap = { openPath };
      await start({ hostPath: '/Users/ottoline/Library/Application Support/Quilltap' });
      pathButton()?.click();
      expect(openPath).toHaveBeenCalledWith('/Users/ottoline/Library/Application Support/Quilltap');
    });
  });

  describe('the copyright line', () => {
    const link = () => footer().querySelector<HTMLAnchorElement>('a.qt-footer-link') as HTMLAnchorElement;
    const startIn = async (year: number) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(`${year}-06-15T12:00:00.000Z`));
      await start({ isDocker: false });
    };

    it('links to the publisher in a new tab, safely', async () => {
      await start({ isDocker: false });
      expect(link().getAttribute('href')).toBe('https://foundry-9.com/');
      expect(link().getAttribute('target')).toBe('_blank');
      expect(link().getAttribute('rel')).toBe('noopener noreferrer');
      expect(link().textContent?.trim()).toMatch(/^© 2025(-\d{4})? Foundry-9 LLC$/);
      expect(footer().querySelector('.qt-footer-separator')?.textContent).toBe('•');
    });

    it('names the first year alone in that year', async () => {
      await startIn(2025);
      expect(link().textContent?.trim()).toBe('© 2025 Foundry-9 LLC');
    });

    it('names the span of years after it', async () => {
      await startIn(2031);
      expect(link().textContent?.trim()).toBe('© 2025-2031 Foundry-9 LLC');
    });
  });
});
