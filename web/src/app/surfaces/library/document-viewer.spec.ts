import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { clearBody } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, routedFetch, type RouteAnswer } from '../../testing/query-harness';
import { DIAGRAM_FILE_DRAWER } from './doors';
import { DocumentViewer, DocumentViewerModal, type ViewableEntry } from './document-viewer';

const T = '2026-11-02T12:00:00.000Z';
const entry = (relativePath: string, more: Partial<ViewableEntry> = {}): ViewableEntry => ({
  id: 'link-1',
  mountPointId: 'mp-1',
  relativePath,
  fileName: relativePath.split('/').pop()!,
  fileType: 'txt',
  fileSizeBytes: 2048,
  originalMimeType: null,
  description: '',
  createdAt: T,
  updatedAt: T,
  ...more,
});
const ITEM = '/api/v1/mount-points/mp-1/files';

function view(of: ViewableEntry, routes: Record<string, RouteAnswer> = {}, providers: Parameters<typeof configureQueryTestBed>[1] = []) {
  const stub = routedFetch(routes);
  vi.stubGlobal('fetch', stub.fetchImpl);
  configureQueryTestBed(createTestQueryClient(), providers);
  const fixture = TestBed.createComponent(DocumentViewer);
  fixture.componentRef.setInput('entry', of);
  document.body.appendChild(fixture.nativeElement as HTMLElement);
  fixture.detectChanges();
  return { fixture, element: fixture.nativeElement as HTMLElement };
}

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

describe('DocumentViewer', () => {
  it('draws Markdown with its frontmatter as a table', async () => {
    const { element } = view(entry('letters/a.md', { fileType: 'markdown' }), {
      [`GET ${ITEM}/letters/a.md?encoding=utf-8`]: { content: '---\ntitle: A letter\ntags: [tea, rain]\n---\n# Dear Ottoline\n\nIt **rained**.' },
    });
    await vi.waitFor(() => expect(element.querySelector('h1')?.textContent).toBe('Dear Ottoline'));
    expect(element.textContent).toContain('A letter');
    expect(element.textContent).toContain('tea, rain');
    expect(element.querySelector('strong')?.textContent).toBe('rained');
  });

  it('colours a code file, and leaves plain text plain', async () => {
    const { fixture, element } = view(entry('data.json', { fileType: 'json' }), {
      [`GET ${ITEM}/data.json?encoding=utf-8`]: { content: '{\n  "cogs": 3\n}' },
      [`GET ${ITEM}/plain.txt?encoding=utf-8`]: { content: 'one\ntwo' },
    });
    const key = () => [...element.querySelectorAll('pre span')].find((s) => s.children.length === 0 && s.textContent === '"cogs"');
    await vi.waitFor(() => expect(key()?.className).toBe('qt-code-token-property'));
    // The theme's colours: nothing inline, which no stylesheet could override (#986).
    expect(element.querySelector('pre')!.className).toBe('qt-code-source qt-code-source-scroll');
    expect(element.querySelector('pre')!.outerHTML).not.toContain('style=');
    expect([...element.querySelectorAll('.qt-code-source-line-number')].map((n) => n.textContent)).toEqual(['1', '2', '3']);
    fixture.componentRef.setInput('entry', entry('plain.txt'));
    await vi.waitFor(() => expect(element.querySelector('pre')?.textContent).toBe('one\ntwo'));
  });

  it('says that some characters could not be read, for every kind of text, and only then', async () => {
    const answer = { content: 'graph TD; cr\uFFFDme-->B', notUtf8: true };
    const { fixture, element } = view(entry('menu.txt'), {
      [`GET ${ITEM}/menu.txt?encoding=utf-8`]: answer,
      [`GET ${ITEM}/menu.md?encoding=utf-8`]: answer,
      [`GET ${ITEM}/menu.mmd?encoding=utf-8`]: answer,
      [`GET ${ITEM}/soup.txt?encoding=utf-8`]: { content: 'a real \uFFFD' },
    });
    const notice = () => element.querySelector('[role="note"]');
    await vi.waitFor(() => expect(notice()?.textContent).toContain('could not be read'));
    await vi.waitFor(() => expect(element.querySelector('pre')?.textContent).toContain('cr\uFFFDme'));
    fixture.componentRef.setInput('entry', entry('soup.txt'));
    await vi.waitFor(() => expect(element.querySelector('pre')?.textContent).toBe('a real \uFFFD'));
    expect(notice()).toBeNull();
    for (const file of [entry('menu.md', { fileType: 'markdown' }), entry('menu.mmd')]) {
      fixture.componentRef.setInput('entry', file);
      await vi.waitFor(() => expect(notice()?.textContent).toContain('UTF-8'));
      fixture.componentRef.setInput('entry', entry('soup.txt'));
      await vi.waitFor(() => expect(notice()).toBeNull());
    }
  });

  it('places a .docx sanitised', async () => {
    const { element } = view(entry('a.docx', { fileType: 'docx' }), {
      [`GET ${ITEM}/a.docx?action=render-html`]: { html: '<h1>Will</h1><script>alert(1)</script><p onclick="x()">I leave <a href="javascript:x()">all</a></p>' },
    });
    await vi.waitFor(() => expect(element.querySelector('h1')?.textContent).toBe('Will'));
    expect(element.querySelector('script')).toBeNull();
    expect(element.querySelector('p')!.hasAttribute('onclick')).toBe(false);
    expect(element.innerHTML).not.toContain('javascript:');
  });

  it('says why a file would not open', async () => {
    const { element } = view(entry('a.docx', { fileType: 'docx' }), { [`GET ${ITEM}/a.docx?action=render-html`]: new Response('', { status: 500 }) });
    await vi.waitFor(() => expect(element.textContent).toContain('The document would not open'));
  });

  it("hands a diagram file's source to the drawer, and says when it is blank", async () => {
    const undo = vi.fn();
    const drawer = vi.fn(() => undo);
    const { fixture, element } = view(
      entry('flow.mmd'),
      { [`GET ${ITEM}/flow.mmd?encoding=utf-8`]: { content: 'graph TD; A-->B' }, [`GET ${ITEM}/blank.mmd?encoding=utf-8`]: { content: ' ' } },
      [{ provide: DIAGRAM_FILE_DRAWER, useValue: drawer }],
    );
    await vi.waitFor(() => expect(drawer).toHaveBeenCalledWith(element.querySelector('.qt-diagram-file-view'), expect.objectContaining({ path: 'flow.mmd', source: 'graph TD; A-->B' })));
    fixture.componentRef.setInput('entry', entry('blank.mmd'));
    await vi.waitFor(() => expect(element.textContent).toContain('This diagram is a blank sheet as yet.'));
    expect(undo).toHaveBeenCalled();
  });

  it('shows a picture, then a line when it will not load', async () => {
    const { fixture, element } = view(entry('a.webp', { fileType: 'blob', originalMimeType: 'image/webp' }));
    expect(element.textContent).toContain('Loading image...');
    element.querySelector('img')!.dispatchEvent(new Event('load'));
    await fixture.whenStable();
    expect(element.textContent).not.toContain('Loading image...');
    element.querySelector('img')!.dispatchEvent(new Event('error'));
    await fixture.whenStable();
    expect(element.textContent).toContain('Failed to load image');
  });

  it('offers the download of a file nothing opens, and of a PDF that will not load', async () => {
    const { fixture, element } = view(entry('a.zip', { fileType: 'blob', originalMimeType: 'application/zip' }));
    expect(element.textContent).toContain('Preview not available for this file type');
    expect(element.querySelector('a')!.getAttribute('download')).toBe('a.zip');
    fixture.componentRef.setInput('entry', entry('a.pdf', { fileType: 'pdf' }));
    await vi.waitFor(() => expect(element.textContent).toContain('Failed to load PDF. Try downloading instead.'), { timeout: 4000 });
  });

  it('in a dialog, names the file and where it is kept', () => {
    configureQueryTestBed(createTestQueryClient());
    const fixture = TestBed.createComponent(DocumentViewerModal);
    fixture.componentRef.setInput('entry', entry('attic/a.zip', { fileType: 'blob', originalMimeType: 'application/zip' }));
    fixture.detectChanges();
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.querySelector('h2')!.textContent).toBe('a.zip');
    expect(dialog.textContent).toContain('attic/a.zip · read-only');
  });
});
