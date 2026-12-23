/**
 * The one door for "is this fenced block a diagram?" in the Angular app, and
 * for drawing a diagram file's source: the port of
 * `components/chat/diagrams/DiagramFence.tsx`. A Markdown surface draws its
 * HTML through `qt-markdown-view` and hands the element here
 * ({@link drawDiagramFences}, {@link drawDiagramLinks}); a diagram file's
 * source goes to `qt-diagram-file` or, from outside a template,
 * {@link drawDiagramFile}. Only this module mounts `qt-diagram-block`.
 *
 * Loaded lazily (`provide-diagrams.ts`), so a surface with no diagram on it
 * never fetches the drawing code.
 */

import {
  ApplicationRef,
  ChangeDetectionStrategy,
  Component,
  EnvironmentInjector,
  computed,
  createComponent,
  input,
  type Type,
} from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import { diagramEngineFor, diagramEngineForPath, isRelativeDiagramLinkTarget, type DiagramStyle } from '@/lib/markdown/diagrams';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import type { EmbedDocument } from '../../library/doors';
import { DiagramBlock } from './diagram-block';

/** How Mermaid and Graphviz are drawn, and whether the text is still arriving. Surfaces outside the Salon pass `clean`. */
export interface DiagramFenceOptions {
  style: DiagramStyle;
  /** Hold the fences as code until the stream ends. */
  streaming?: boolean;
}

/**
 * A diagram file's source, drawn by the engine its name names (never guessed
 * from its text). Nothing when the name is not a diagram file's. The port of
 * `DiagramFile`.
 */
@Component({
  selector: 'qt-diagram-file',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DiagramBlock],
  host: { class: 'contents' },
  template: `
    @if (engine(); as engine) {
      <qt-diagram-block [engine]="engine" [language]="engine" [source]="text()" [diagramStyle]="diagramStyle()" />
    }
  `,
})
export class DiagramFile {
  /** The file's path or name (or a link's URL): its extension picks the engine. */
  readonly path = input.required<string>();
  readonly source = input.required<string>();
  readonly diagramStyle = input.required<DiagramStyle>();

  protected readonly engine = computed(() => diagramEngineForPath(this.path()));
  protected readonly text = computed(() => this.source().replace(/\n$/, ''));
}

/** How long a linked diagram's source is kept before it is read again. */
const DIAGRAM_LINK_STALE_MS = 60_000;

/**
 * A Markdown image whose target is a diagram file, drawn as the diagram: the
 * port of `DiagramLink` (`components/chat/diagrams/DiagramLink.tsx`). The
 * server reads the target (`read-diagram-source`); the browser never fetches
 * it. A relative target is read against the document that holds it, and stays
 * its label without one. While the source is on its way, and when it cannot be
 * read, the link shows as itself.
 */
@Component({
  selector: 'qt-diagram-link',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DiagramFile],
  host: { class: 'contents' },
  template: `
    @if (source.data(); as read) {
      <span class="qt-diagram-link" role="figure" [attr.aria-label]="label()">
        <qt-diagram-file [path]="href()" [source]="read.source" [diagramStyle]="diagramStyle()" />
      </span>
    } @else if (inert()) {
      <span class="qt-diagram-link qt-diagram-link--unread" [title]="href()">{{ label() }}</span>
    } @else {
      <a [href]="href()" target="_blank" rel="noopener noreferrer" class="qt-link qt-diagram-link--unread">{{ label() }}</a>
    }
  `,
})
export class DiagramLink {
  /** A `qtap://` or `http(s)` address of a diagram file, or a relative path to one. */
  readonly href = input.required<string>();
  /** The document that holds the link; a relative target needs it. */
  readonly document = input<EmbedDocument | null>(null);
  /** The image's alt text, shown on the plain link. */
  readonly alt = input<string>('');
  readonly diagramStyle = input.required<DiagramStyle>();

  private readonly relative = computed(() => isRelativeDiagramLinkTarget(this.href()));
  protected readonly label = computed(() => this.alt() || this.href());
  // A qtap:// address is not a web page, and a relative path would be read
  // against the app's own address; each stays a label, not an anchor.
  protected readonly inert = computed(() => this.relative() || /^qtap:/i.test(this.href()));

  protected readonly source = injectQuery(() => {
    const href = this.href();
    const relative = this.relative();
    // Only a relative link is read against its document.
    const base = relative ? this.document() : null;
    return {
      queryKey: queryKeys.documents.diagramSource(href, base),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        apiFetch<{ engine: string; source: string }>('/api/v1/documents?action=read-diagram-source', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(base ? { href, document: base } : { href }),
          signal,
        }),
      // A relative link with no document has nothing to be resolved against.
      enabled: !relative || !!base,
      staleTime: DIAGRAM_LINK_STALE_MS,
      retry: false,
    };
  });
}

/** What mounting a component outside a template needs. */
export interface DiagramHost {
  appRef: ApplicationRef;
  environment: EnvironmentInjector;
}

/** Draw `component` on a new element that `place` puts in the page; answers what takes it away again, leaving `instead` in its place. */
function mount<C>(
  { appRef, environment }: DiagramHost,
  component: Type<C>,
  inputs: Record<string, unknown>,
  place: (element: HTMLElement) => void,
  instead: readonly Node[] = [],
): () => void {
  const element = document.createElement('span');
  const ref = createComponent(component, { environmentInjector: environment, hostElement: element });
  for (const [name, value] of Object.entries(inputs)) ref.setInput(name, value);
  place(element);
  appRef.attachView(ref.hostView);
  return () => {
    element.replaceWith(...instead);
    appRef.detachView(ref.hostView);
    ref.destroy();
  };
}

/** The same, standing where `original` stood until it is undone. */
function mountInPlaceOf<C>(ng: DiagramHost, original: Element, component: Type<C>, inputs: Record<string, unknown>): () => void {
  return mount(ng, component, inputs, (element) => original.replaceWith(element), [original]);
}

/** Draw a diagram file's source into `host`; answers what undoes it. */
export function drawDiagramFile(ng: DiagramHost, host: HTMLElement, diagram: { path: string; source: string; style: DiagramStyle }): () => void {
  return mount(ng, DiagramFile, { path: diagram.path, source: diagram.source, diagramStyle: diagram.style }, (element) => host.append(element));
}

/** Draw every diagram fence in `root` in place of its code block; answers what puts the code back. */
export function drawDiagramFences(ng: DiagramHost, root: HTMLElement, { style, streaming = false }: DiagramFenceOptions): () => void {
  const undo = [...root.querySelectorAll('pre')].flatMap((block) => {
    const code = block.firstElementChild;
    if (code?.localName !== 'code') return [];
    const language = /language-(\w+)/.exec(code.className)?.[1];
    const engine = diagramEngineFor(language);
    if (!language || !engine) return [];
    const source = (code.textContent ?? '').replace(/\n$/, '');
    return [mountInPlaceOf(ng, block, DiagramBlock, { engine, language, source, diagramStyle: style, streaming })];
  });
  return () => undo.forEach((one) => one());
}

/**
 * Draw every diagram link in `root`: the marks `qt-markdown-document-view`
 * leaves (`.qt-diagram-link--unread`, the target in `data-href`). Answers what puts the marks back.
 */
export function drawDiagramLinks(ng: DiagramHost, root: HTMLElement, document: EmbedDocument | null, style: DiagramStyle): () => void {
  const undo = [...root.querySelectorAll<HTMLElement>('.qt-diagram-link--unread[data-href]')].map((mark) => {
    const href = mark.dataset['href'] ?? '';
    const label = mark.textContent ?? '';
    return mountInPlaceOf(ng, mark, DiagramLink, { href, document, alt: label === href ? '' : label, diagramStyle: style });
  });
  return () => undo.forEach((one) => one());
}
