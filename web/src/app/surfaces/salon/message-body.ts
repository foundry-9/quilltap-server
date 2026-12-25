import {
  ApplicationRef,
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  EnvironmentInjector,
  computed,
  createComponent,
  effect,
  inject,
  input,
  signal,
  untracked,
  type ComponentRef,
  type Type,
  Injector,
  runInInjectionContext,
} from '@angular/core';

import { rehypeMentionMarkers, splitMentionMarkers } from '@/lib/chat/mention-markers';
import { DEFAULT_DIALOGUE_DETECTION, DEFAULT_RENDERING_PATTERNS } from '@/lib/chat/roleplay-rendering';
import { diagramEngineFor, hasDiagramFence, hasDiagramImageLink, type DiagramStyle } from '@/lib/markdown/diagrams';
import { shouldCurlQuotes } from '@/lib/markdown/typography';
import type { DialogueDetection, RenderingPattern } from '@/lib/schemas/template.types';
import type { MentionChipData } from '@/lib/ui/salon/mention-chips';

import { injectChatSettings } from '../../data/chat-settings';
import { MarkdownView } from '../../editor/markdown/markdown-view';
import { IMAGES_HIDDEN } from '../../ui/avatar';
import { Icon } from '../../ui/icon';
import { markDiagramLink } from '../document/diagrams/mark-diagram-link';
import { DOCUMENT_EMBEDS } from '../library/doors';
import { markQtapLink } from '../qtap-links/inert-mark';
import { MentionChip } from './mention-chip';

/** What stands for a picture in the prose while the Salon's images are hidden. */
@Component({
  selector: 'qt-hidden-inline-image',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'contents' },
  template: `<span
    class="inline-flex items-center gap-1 px-2 py-0.5 rounded qt-bg-muted qt-text-secondary text-xs align-middle"
    role="img"
    [attr.aria-label]="words()"
    ><qt-icon name="eye-off" class="w-3 h-3" />{{ words() }}</span
  >`,
})
export class HiddenInlineImage {
  readonly alt = input<string>();
  protected readonly words = computed(() => (this.alt() ? `Image hidden: ${this.alt()}` : 'Image hidden'));
}

/** A node of the tree the shared mention marker reads, standing for one in the page. */
interface MarkedNode {
  type: 'root' | 'element' | 'text';
  tagName?: string;
  value?: string;
  children?: MarkedNode[];
  text?: Text;
}

/**
 * The page's nodes as the marker reads them. The spans the roleplay layer wraps
 * text in are passed through when their text is still the paragraph's own.
 */
function markedTree(root: Element): { tree: MarkedNode; texts: MarkedNode[] } {
  const texts: MarkedNode[] = [];
  const childrenOf = (node: Node): MarkedNode[] =>
    [...node.childNodes].flatMap((child): MarkedNode[] => {
      if (child instanceof Text) {
        const text: MarkedNode = { type: 'text', value: child.data, text: child };
        texts.push(text);
        return [text];
      }
      if (!(child instanceof Element) || child.classList.contains('katex')) return [];
      const tagName = child.tagName.toLowerCase();
      if (tagName === 'span') return childrenOf(child);
      return [{ type: 'element', tagName, children: childrenOf(child) }];
    });
  return { tree: { type: 'root', children: childrenOf(root) }, texts };
}

/**
 * A message's words, drawn. The Markdown goes to the page through
 * `qt-markdown-view`'s one door; what has behaviour of its own is attached to
 * its nodes here: the copy button of a code block, links that open outside the
 * app, name chips, the tile that stands for a hidden image, and the inert mark
 * a `qtap://` link is until its target is found. Those links are brought to
 * life, and diagrams drawn, by whoever provides `DOCUMENT_EMBEDS` (L24, L8).
 *
 * HTML the server made is shown as it is where nothing need be added: no chip,
 * no `qtap://` address, no diagram, and no image while images are hidden.
 */
@Component({
  selector: 'qt-message-body',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MarkdownView],
  // Words are drawn a moment after their row is; until then its height says nothing.
  host: { class: 'contents', '[attr.data-undrawn]': "drawn() ? null : ''" },
  template: `
    <qt-markdown-view
      [class]="
        html()
          ? 'qt-chat-message-content qt-prose prose prose-sm qt-prose-auto'
          : 'qt-chat-message-content qt-prose prose prose-sm qt-prose-auto message-content'
      "
      [content]="content()"
      [html]="html()"
      [renderingPatterns]="patterns()"
      [dialogueDetection]="dialogueDetection()"
      [displayQuotes]="curlQuotes()"
      (rendered)="drawn.set({ root: $event, server: html() !== null })"
    />
  `,
})
export class MessageBody {
  readonly content = input.required<string>();
  readonly renderedHtml = input<string | null>();
  readonly patterns = input<RenderingPattern[]>();
  readonly dialogueDetection = input<DialogueDetection | null>();
  readonly mentions = input<readonly MentionChipData[]>([]);
  /** The words are still arriving: a diagram stays code until they have. */
  readonly streaming = input(false);
  /** The hand diagrams are drawn in: the author's. */
  readonly diagramStyle = input<DiagramStyle>('clean');

  private readonly imagesHidden = inject(IMAGES_HIDDEN);
  private readonly embeds = inject(DOCUMENT_EMBEDS);
  /** An embed asks which tab, and so which chat, it is drawn in. */
  private readonly injector = inject(Injector);
  private readonly app = inject(ApplicationRef);
  private readonly environment = inject(EnvironmentInjector);
  private readonly displayQuotes = injectChatSettings((settings) => settings.smartTypographySettings?.displayQuotes);

  /** The element, each time its words have been drawn afresh, and whether from the server's HTML. */
  protected readonly drawn = signal<{ root: HTMLElement; server: boolean } | null>(null);
  /** The same names read again leave the chips, and the card open on one, as they are. */
  private readonly chips = computed(() => this.mentions(), { equal: (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b) });

  protected readonly html = computed(() => {
    const html = this.renderedHtml();
    const content = this.content();
    if (!html || this.mentions().length > 0 || content.includes('qtap://')) return null;
    if (hasDiagramFence(content) || hasDiagramImageLink(content)) return null;
    return this.imagesHidden() && /<img\b/i.test(html) ? null : html;
  });
  protected readonly curlQuotes = computed(() => {
    const patterns = this.patterns();
    return shouldCurlQuotes({
      displayQuotes: this.displayQuotes.data(),
      renderingPatterns: patterns?.length ? patterns : DEFAULT_RENDERING_PATTERNS,
      dialogueDetection: this.dialogueDetection() || DEFAULT_DIALOGUE_DETECTION,
    });
  });

  private undo: Array<() => void> = [];

  constructor() {
    effect(() => {
      const drawn = this.drawn();
      untracked(() => this.undress());
      // The server's HTML stays on the page until the Markdown that takes its
      // place is drawn: a chip put in it would go then, with the card open on it.
      if (!drawn || drawn.server || this.html()) return;
      const { root } = drawn;
      this.dressCode(root);
      for (const link of root.querySelectorAll<HTMLAnchorElement>('a[href]')) {
        if (markQtapLink(link)) continue;
        const href = link.getAttribute('href') ?? '';
        if (href.startsWith('/') && !href.startsWith('//')) {
          link.removeAttribute('target');
          continue;
        }
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
      }
      for (const image of root.querySelectorAll('img')) markDiagramLink(image);
      if (this.imagesHidden()) this.hideImages(root);
      this.placeChips(root, this.chips());
      if (this.streaming()) return;
      const style = this.diagramStyle();
      for (const embed of this.embeds) this.undo.push(runInInjectionContext(this.injector, () => embed(root, null, style)));
    });
    inject(DestroyRef).onDestroy(() => {
      for (const undo of this.undo) undo();
    });
  }

  private undress(): void {
    for (const undo of this.undo) undo();
    this.undo = [];
    // A name whose chip has gone joins the text around it again, so it can be found once more.
    this.drawn()?.root.normalize();
  }

  /** A code block in its frame, with the button that copies it. A diagram has its own, and is left for the embed that draws it. */
  private dressCode(root: HTMLElement): void {
    for (const pre of root.querySelectorAll('pre')) {
      if (pre.closest('.qt-code-block-container')) continue;
      if (!this.streaming() && diagramEngineFor(/language-(\w+)/.exec(pre.firstElementChild?.className ?? '')?.[1])) continue;
      const doc = pre.ownerDocument;
      const frame = doc.createElement('div');
      frame.className = 'qt-code-block-container relative w-full max-w-full overflow-hidden rounded my-2';
      const button = doc.createElement('button');
      button.type = 'button';
      const label = doc.createElement('span');
      label.className = 'qt-copy-button-text';
      const mark = doc.createTextNode('');
      const show = (copied: boolean) => {
        button.className = `qt-copy-button qt-code-block-copy${copied ? ' qt-copy-button-success' : ''}`;
        button.title = copied ? 'Copied!' : 'Copy to clipboard';
        mark.data = copied ? '✓' : '📋';
        label.textContent = copied ? 'Copied' : 'Copy';
      };
      show(false);
      button.append(mark, label);
      let timer: ReturnType<typeof setTimeout> | undefined;
      button.addEventListener('click', () => {
        void navigator.clipboard
          .writeText((pre.textContent ?? '').replace(/\n$/, ''))
          .then(() => {
            show(true);
            clearTimeout(timer);
            timer = setTimeout(() => show(false), 2000);
          })
          .catch((err: unknown) => console.warn('[Salon] Clipboard write refused', err));
      });
      this.undo.push(() => {
        clearTimeout(timer);
        pre.removeAttribute('style');
        frame.replaceWith(pre);
      });
      pre.style.margin = '0';
      pre.style.paddingTop = '2.5rem';
      pre.style.whiteSpace = 'pre-wrap';
      pre.style.overflowWrap = 'break-word';
      pre.replaceWith(frame);
      frame.append(button, pre);
    }
  }

  private hideImages(root: HTMLElement): void {
    for (const image of root.querySelectorAll('img')) {
      const hidden = this.draw(HiddenInlineImage, image);
      hidden.ref.setInput('alt', image.alt || undefined);
      image.replaceWith(hidden.element);
    }
  }

  /** The first place each name is written becomes its chip, by the marker. */
  private placeChips(root: HTMLElement, mentions: readonly MentionChipData[]): void {
    if (mentions.length === 0) return;
    const { tree, texts } = markedTree(root);
    rehypeMentionMarkers(mentions)(tree);
    for (const { text, value } of texts) {
      if (!text || value === undefined || value === text.data) continue;
      text.replaceWith(
        ...splitMentionMarkers(value).map((run) => {
          if (typeof run === 'string') return run;
          const chip = this.draw(MentionChip, document.createTextNode(run.text));
          chip.ref.setInput('mention', mentions[run.index]);
          chip.ref.setInput('text', run.text);
          return chip.element;
        }),
      );
    }
  }

  /** A component to put in the words. When it goes, `stoodFor` takes its place: the words stay whole. */
  private draw<T>(component: Type<T>, stoodFor: Node): { ref: ComponentRef<T>; element: HTMLElement } {
    const element = document.createElement('span');
    const ref = createComponent(component, { environmentInjector: this.environment, hostElement: element });
    this.app.attachView(ref.hostView);
    this.undo.push(() => {
      element.replaceWith(stoodFor);
      ref.destroy();
    });
    return { ref, element };
  }
}
