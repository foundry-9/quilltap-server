import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clearDiagramRenderCache, diagramCacheKey, diagramRenderCache } from '@/lib/ui/diagrams/drawing';

import { clearBody } from '../../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, jsonResponse, routedFetch, type RouteAnswer } from '../../../testing/query-harness';
import { DiagramFileView } from '../../library/diagram-file-view';
import { MarkdownDocumentView } from '../../library/markdown-document-view';
import type { EmbedDocument } from '../../library/doors';
import { DiagramLightbox } from './diagram-lightbox';
import { provideDiagrams } from './provide-diagrams';

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200"><rect width="400" height="200"/></svg>';
const READ = '/api/v1/documents?action=read-diagram-source';
const KEPT: EmbedDocument = { scope: 'document_store', mountPoint: 'mp-1', filePath: 'notes/plan.md' };

function setUp(routes: Record<string, RouteAnswer> = {}) {
  const stub = routedFetch(routes);
  vi.stubGlobal('fetch', stub.fetchImpl);
  configureQueryTestBed(createTestQueryClient(), [provideDiagrams()]);
  return stub;
}

function read(content: string, keptAt: EmbedDocument | null = null) {
  const fixture = TestBed.createComponent(MarkdownDocumentView);
  fixture.componentRef.setInput('content', content);
  fixture.componentRef.setInput('keptAt', keptAt);
  document.body.append(fixture.nativeElement as HTMLElement);
  fixture.detectChanges();
  return { fixture, element: fixture.nativeElement as HTMLElement };
}

const button = (root: ParentNode, name: string) =>
  [...root.querySelectorAll('button')].find((one) => (one.getAttribute('aria-label') ?? one.textContent)!.trim() === name)!;

beforeEach(() => clearDiagramRenderCache());
afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

describe('a diagram in a document', () => {
  it('draws a fence with its toolbar, and leaves ordinary code alone', async () => {
    setUp();
    const { element } = read(`\`\`\`svg\n${SVG}\n\`\`\`\n\n\`\`\`js\nlet a = 1\n\`\`\``);
    await vi.waitFor(() => expect(element.querySelector('.qt-diagram-canvas svg rect')).not.toBeNull());

    expect(element.querySelector('.qt-diagram')!.getAttribute('data-diagram-engine')).toBe('svg');
    expect(element.querySelector('.qt-diagram')!.hasAttribute('data-diagram-style')).toBe(false);
    expect(element.querySelector('.qt-diagram-canvas')!.getAttribute('aria-label')).toBe('Drawing — open to zoom and copy');
    expect(element.querySelector('code.language-js')!.textContent).toBe('let a = 1\n');

    button(element, 'View source').click();
    await vi.waitFor(() => expect(element.querySelector('.qt-code-block-container code')?.textContent).toContain(SVG));
    // Its box and its colours are the theme's: classes, and nothing inline (#986).
    const block = element.querySelector('.qt-code-block-container')!;
    expect(block.querySelector('.qt-code-source.qt-code-source-wrapped')).not.toBeNull();
    await vi.waitFor(() => expect([...block.querySelectorAll('.qt-code-token-selector')].map((s) => s.textContent)).toContain('svg'));
    expect(block.outerHTML).not.toContain('style=');
    expect(button(element, 'Hide source').getAttribute('aria-pressed')).toBe('true');
  });

  it('shows the note, the engine\'s words and the code of a fence that cannot be drawn', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    setUp();
    const { element } = read('```svg\nnot a drawing\n```');
    await vi.waitFor(() => expect(element.querySelector('.qt-diagram-error-note')).not.toBeNull());
    expect(element.querySelector('.qt-diagram-error-note')!.textContent).toBe('The draughtsman’s pen has blotted — the diagram below could not be drawn.');
    expect(element.querySelector('summary')!.textContent).toBe('What the SVG engine said');
    expect(element.querySelector('.qt-code-block-container')!.textContent).toContain('not a drawing');
  });

  it('strips what a drawing may not carry', async () => {
    setUp();
    const { element } = read('```svg\n<svg xmlns="http://www.w3.org/2000/svg" onload="boom()"><script>boom()</script><circle r="4"/></svg>\n```');
    await vi.waitFor(() => expect(element.querySelector('.qt-diagram-canvas circle')).not.toBeNull());
    expect(element.querySelector('script')).toBeNull();
    expect(element.querySelector('.qt-diagram-canvas svg')!.hasAttribute('onload')).toBe(false);
  });

  it('draws a relative link through the server, read against its document', async () => {
    const stub = setUp({ [`POST ${READ}`]: { engine: 'svg', source: SVG } });
    const { element } = read('![Flow](../diagrams/flow.svg)', KEPT);
    await vi.waitFor(() => expect(element.querySelector('.qt-diagram-link svg rect')).not.toBeNull());
    expect(element.querySelector('[role="figure"]')!.getAttribute('aria-label')).toBe('Flow');
    const body = stub.requests.find((one) => one.url === READ)!.body;
    expect(body).toEqual({ href: '../diagrams/flow.svg', document: KEPT });
  });

  it('keeps a link as its label when there is no document, or its source cannot be read', async () => {
    const stub = setUp({ [`POST ${READ}`]: jsonResponse({ error: 'No such diagram' }, 404) });
    const { element } = read('![Flow](../diagrams/flow.svg) and ![Web](https://example.test/a.svg)');
    await vi.waitFor(() => expect(stub.requests).toHaveLength(1));
    await vi.waitFor(() => expect(element.querySelector('a.qt-diagram-link--unread')?.textContent).toBe('Web'));
    expect(element.querySelector('span.qt-diagram-link--unread')!.textContent).toBe('Flow');
    expect(stub.requests[0].body).toEqual({ href: 'https://example.test/a.svg' });
  });

  it('draws a diagram file in the preview, by the engine its name names', async () => {
    setUp();
    const source = 'graph TD; A-->B';
    // A drawing already made shows without the engine, which cannot lay out text here.
    diagramRenderCache.set(diagramCacheKey('mermaid', 'clean', 'default|light|0', source), SVG);
    const fixture = TestBed.createComponent(DiagramFileView);
    fixture.componentRef.setInput('path', 'flow.mmd');
    fixture.componentRef.setInput('content', `${source}\n`);
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    await vi.waitFor(() => expect(element.querySelector('.qt-diagram')).not.toBeNull());
    expect(element.querySelector('.qt-diagram')!.getAttribute('data-diagram-engine')).toBe('mermaid');
    expect(element.querySelector('.qt-diagram')!.getAttribute('data-diagram-style')).toBe('clean');
  });
});

describe('DiagramLightbox', () => {
  // jsdom lays nothing out; give every element the viewport's size.
  const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
  const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
  beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 1048 });
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 648 });
  });
  afterEach(() => {
    if (width) Object.defineProperty(HTMLElement.prototype, 'clientWidth', width);
    else delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
    if (height) Object.defineProperty(HTMLElement.prototype, 'clientHeight', height);
    else delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
  });

  async function open(svg = SVG) {
    setUp();
    const fixture = TestBed.createComponent(DiagramLightbox);
    fixture.componentRef.setInput('svg', svg);
    fixture.componentRef.setInput('label', 'Diagram, enlarged');
    const closed = vi.fn();
    fixture.componentInstance.closed.subscribe(closed);
    const element = fixture.nativeElement as HTMLElement;
    document.body.append(element);
    await fixture.whenStable();
    const zoom = () => element.querySelector('.qt-diagram-lightbox-zoom')!.textContent;
    const press = async (name: string) => {
      button(element, name).click();
      await fixture.whenStable();
    };
    return { fixture, element, closed, zoom, press };
  }

  it('opens at Fit, and switches between 100% and Fit', async () => {
    const { element, zoom, press } = await open();
    expect(element.querySelector('[role="dialog"]')!.getAttribute('aria-label')).toBe('Diagram, enlarged');
    // (1048 − 48) / 400 = 2.5
    expect(zoom()).toBe('250%');
    expect(button(element, 'Fit').getAttribute('aria-pressed')).toBe('true');
    await press('100%');
    expect(zoom()).toBe('100%');
    expect(button(element, 'Fit').getAttribute('aria-pressed')).toBe('false');
    await press('Zoom out');
    expect(zoom()).toBe('80%');
    await press('Fit');
    expect(zoom()).toBe('250%');
  });

  it('gives a drawing with no viewBox one, so zooming scales it', async () => {
    const { element } = await open('<svg xmlns="http://www.w3.org/2000/svg" width="544" height="325"><rect width="544" height="325"/></svg>');
    expect(element.querySelector('.qt-diagram-lightbox-sheet svg')!.getAttribute('viewBox')).toBe('0 0 544 325');
  });

  it('zooms in on the wheel', async () => {
    const { fixture, element, zoom, press } = await open();
    await press('100%');
    element.querySelector('.qt-diagram-lightbox-viewport')!.dispatchEvent(new WheelEvent('wheel', { deltaY: -200, bubbles: true, cancelable: true }));
    await fixture.whenStable();
    expect(parseInt(zoom()!, 10)).toBeGreaterThan(100);
  });

  it('closes on Escape before anything behind it hears the key', async () => {
    const { closed } = await open();
    const behind = vi.fn();
    document.addEventListener('keydown', behind);
    (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(closed).toHaveBeenCalledTimes(1);
    expect(behind).not.toHaveBeenCalled();
    document.removeEventListener('keydown', behind);
  });

  it('shows transparency behind the drawing when it is ticked', async () => {
    const { fixture, element } = await open();
    element.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    await fixture.whenStable();
    expect(element.querySelector('.qt-diagram-lightbox-sheet')!.getAttribute('data-transparent')).toBe('true');
    element.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
  });
});
