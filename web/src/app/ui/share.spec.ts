import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { resetShareState } from '@/lib/share-utils';

import { clearBody, mount, settle } from '../testing/dom';
import { ShareService } from './share';
import { ToastService } from './toast.service';

/** A file row: its Share control shows only where sharing can work. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (share.canShareFile('chapter-one.md')) {
      <button
        #button
        type="button"
        (click)="share.shareFile({ url: '/api/v1/files/f1', filename: 'chapter-one.md' }, button)"
      >
        Share…
      </button>
    }
  `,
})
class FileRow {
  protected readonly share = inject(ShareService);
}

describe('ShareService', () => {
  const service = () => TestBed.inject(ShareService);

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    resetShareState();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    clearBody();
  });

  /** The Electron shell's bridge. */
  function installShell(result: { ok: boolean; error?: string } = { ok: true }) {
    const shellShare = vi.fn(async () => result);
    vi.stubGlobal('quilltap', { share: shellShare });
    return shellShare;
  }

  /** A browser with the Web Share API. */
  function installBrowser(shareImpl: (data: ShareData) => Promise<void>) {
    const browserShare = vi.fn(shareImpl);
    vi.stubGlobal('navigator', { userAgent: 'spec', share: browserShare, canShare: () => true });
    return browserShare;
  }

  function named(name: string): Error {
    const error = new Error(name);
    error.name = name;
    return error;
  }

  const messages = () =>
    TestBed.inject(ToastService)
      .toasts()
      .map((toast) => ({ type: toast.type, message: toast.message }));

  describe('where nothing can share', () => {
    it('reports no support and hides every Share control', () => {
      expect(service().support()).toBe('none');
      expect(service().canShareFile('chapter-one.md')).toBe(false);
      expect(service().canShareFile('portrait.png', 'image/png')).toBe(false);
    });

    it('says the parcel would not be handed over if a share is asked for anyway', async () => {
      await service().shareFile({ url: '/api/v1/files/f1', filename: 'chapter-one.md' });
      expect(messages()).toEqual([{ type: 'error', message: 'Alas, the parcel would not be handed over.' }]);
      expect(console.error).toHaveBeenCalledWith('Failed to share', { error: 'Sharing is not available here' });
    });
  });

  describe('in the shell', () => {
    it('reports the shell and offers Share for any file', () => {
      installShell();
      expect(service().support()).toBe('shell');
      expect(service().canShareFile('archive.zip')).toBe(true);
    });

    it('shares a served file by its URL, with the menu anchored beneath the control', async () => {
      const shellShare = installShell();
      const button = document.createElement('button');
      button.getBoundingClientRect = () => ({ left: 120, bottom: 48, top: 20, right: 180 }) as DOMRect;

      await service().shareFile({ url: '/api/v1/files/f1', filename: 'chapter-one.md' }, button);

      expect(shellShare).toHaveBeenCalledWith({
        title: 'chapter-one.md',
        files: [{ filename: 'chapter-one.md', url: '/api/v1/files/f1' }],
        anchor: { x: 120, y: 48 },
      });
      expect(messages()).toEqual([]);
    });

    it('shares without an anchor when no control is named', async () => {
      const shellShare = installShell();
      await service().shareFile({ url: '/api/v1/files/f1', filename: 'chapter-one.md', title: 'Chapter One' });
      expect(shellShare).toHaveBeenCalledWith({
        title: 'Chapter One',
        files: [{ filename: 'chapter-one.md', url: '/api/v1/files/f1' }],
        anchor: undefined,
      });
    });

    it('shares bytes made in the page', async () => {
      const shellShare = installShell();
      const button = document.createElement('button');
      button.getBoundingClientRect = () => ({ left: 10, bottom: 30 }) as DOMRect;
      const blob = { arrayBuffer: async () => new ArrayBuffer(3) } as Blob;

      await service().shareBlob({ blob, filename: 'diagram.svg' }, button);

      expect(shellShare).toHaveBeenCalledTimes(1);
      const payload = shellShare.mock.calls[0] as unknown as [{ title: string; files: Array<{ filename: string; data: ArrayBuffer }>; anchor: unknown }];
      expect(payload[0].title).toBe('diagram.svg');
      expect(payload[0].files[0].filename).toBe('diagram.svg');
      expect(payload[0].files[0].data.byteLength).toBe(3);
      expect(payload[0].anchor).toEqual({ x: 10, y: 30 });
      expect(messages()).toEqual([]);
    });

    it('shows the error toast, and logs, when the shell refuses', async () => {
      installShell({ ok: false, error: 'No share menu here' });
      await expect(service().shareFile({ url: '/api/v1/files/f1', filename: 'chapter-one.md' })).resolves.toBeUndefined();
      expect(messages()).toEqual([{ type: 'error', message: 'Alas, the parcel would not be handed over.' }]);
      expect(console.error).toHaveBeenCalledWith('Failed to share', { error: 'No share menu here' });
    });
  });

  describe('in a browser with the Web Share API', () => {
    const file = () => new Blob(['once upon a time'], { type: 'text/markdown' });

    it('reports the browser route and asks it about the file', () => {
      installBrowser(async () => {});
      expect(service().support()).toBe('web');
      expect(service().canShareFile('chapter-one.md')).toBe(true);
    });

    it('says nothing when the share completes', async () => {
      const browserShare = installBrowser(async () => {});
      await service().shareBlob({ blob: file(), filename: 'chapter-one.md' });
      expect(browserShare).toHaveBeenCalledTimes(1);
      expect(messages()).toEqual([]);
    });

    it('says nothing when the person closes the sheet', async () => {
      installBrowser(async () => {
        throw named('AbortError');
      });
      await service().shareBlob({ blob: file(), filename: 'chapter-one.md' });
      expect(messages()).toEqual([]);
      expect(console.error).not.toHaveBeenCalled();
    });

    it('asks for a second press when making the file outlasted the click', async () => {
      installBrowser(async () => {
        throw named('NotAllowedError');
      });
      await service().shareBlob({ blob: file(), filename: 'chapter-one.md', retryKey: 'chapter-one' });
      expect(messages()).toEqual([
        {
          type: 'info',
          message: 'The parcel is wrapped and waiting. Press Share once more to send it on its way.',
        },
      ]);
    });

    it('shows the error toast when the browser refuses outright', async () => {
      installBrowser(async () => {
        throw named('DataError');
      });
      await service().shareBlob({ blob: file(), filename: 'chapter-one.md' });
      expect(messages()).toEqual([{ type: 'error', message: 'Alas, the parcel would not be handed over.' }]);
    });
  });

  describe('on a surface', () => {
    it('draws no Share control where nothing can share', async () => {
      const { fixture, element } = mount(FileRow);
      await settle(fixture);
      expect(element.querySelector('button')).toBeNull();
    });

    it('draws the control in the shell and shares from it', async () => {
      const shellShare = installShell();
      const { fixture, element } = mount(FileRow);
      await settle(fixture);
      const button = element.querySelector('button')!;
      expect(button.textContent?.trim()).toBe('Share…');
      button.getBoundingClientRect = () => ({ left: 300, bottom: 90 }) as DOMRect;

      button.click();
      await settle(fixture);
      expect(shellShare).toHaveBeenCalledWith({
        title: 'chapter-one.md',
        files: [{ filename: 'chapter-one.md', url: '/api/v1/files/f1' }],
        anchor: { x: 300, y: 90 },
      });
    });
  });
});
