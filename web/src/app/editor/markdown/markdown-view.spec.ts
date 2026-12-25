import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import type { DialogueDetection, RenderingPattern } from '@/lib/schemas/template.types';

import { clearBody, mount, settle } from '../../testing/dom';
import { MarkdownView } from './markdown-view';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MarkdownView],
  template: `
    @if (shown()) {
      <qt-markdown-view
        class="qt-chat-message-content qt-prose prose prose-sm qt-prose-auto message-content"
        [content]="content()"
        [html]="html()"
        [renderingPatterns]="renderingPatterns()"
        [dialogueDetection]="dialogueDetection()"
        [displayQuotes]="displayQuotes()"
        (rendered)="draws.push($event)"
      />
    }
  `,
})
class Host {
  readonly shown = signal(true);
  readonly content = signal('');
  readonly html = signal<string | null>(null);
  readonly renderingPatterns = signal<RenderingPattern[] | undefined>(undefined);
  readonly dialogueDetection = signal<DialogueDetection | null | undefined>(undefined);
  readonly displayQuotes = signal(false);
  /** The element handed to `(rendered)`, once per draw. */
  readonly draws: HTMLElement[] = [];
}

/** Mount the host with its first values and wait for the first draw. */
async function show(first: (host: Host) => void) {
  const mounted = mount(Host);
  const host = mounted.fixture.componentInstance;
  first(host);
  await drawn(mounted.fixture, host, 1);
  const view = mounted.element.querySelector<HTMLElement>('qt-markdown-view');
  if (!view) throw new Error('No qt-markdown-view');
  return { ...mounted, host, view };
}

/** Wait until the view has drawn `count` times in all. */
async function drawn(fixture: Parameters<typeof settle>[0], host: Host, count: number): Promise<void> {
  await settle(fixture);
  await vi.waitFor(() => expect(host.draws.length).toBeGreaterThanOrEqual(count), { timeout: 10_000 });
}

/** Let every pending render resolve: longer than any draw above took. */
async function quiet(fixture: Parameters<typeof settle>[0]): Promise<void> {
  await settle(fixture);
  await new Promise((resolve) => setTimeout(resolve, 150));
  await settle(fixture);
}

afterEach(() => clearBody());

describe('qt-markdown-view: Markdown', () => {
  it('renders Markdown into the element, which keeps the caller’s classes', async () => {
    const { view, host } = await show((h) => h.content.set('# The Tide Table\n\nThe ferry leaves at **nine**.\n\n- oars\n- lantern'));
    expect(view.querySelector('h1')?.textContent).toBe('The Tide Table');
    expect(view.querySelector('strong')?.textContent).toBe('nine');
    expect([...view.querySelectorAll('li')].map((item) => item.textContent)).toEqual(['oars', 'lantern']);
    expect(view.className).toContain('qt-chat-message-content qt-prose prose prose-sm qt-prose-auto message-content');
    expect(host.draws).toEqual([view]);
  });

  it('trims the content, so a leading tab is not a code block', async () => {
    const { view } = await show((h) => h.content.set('\tThe gaslight flickered.\n'));
    expect(view.innerHTML).toBe('<p>The gaslight flickered.</p>');
  });

  it('treats a single newline as a line break and draws GFM', async () => {
    const { view } = await show((h) => h.content.set('first line\nsecond line\n\n~~struck~~\n\n- [x] oil the gears\n- [ ] wind the clock'));
    expect(view.querySelector('p br')).not.toBeNull();
    expect(view.querySelector('del')?.textContent).toBe('struck');
    const boxes = [...view.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    expect(boxes.map((box) => [box.checked, box.disabled])).toEqual([[true, true], [false, true]]);
  });

  it('highlights a fenced block with a language and leaves one without', async () => {
    const { view } = await show((h) => h.content.set('```js\nconst tide = 9;\n```\n\n```\nplain words\n```'));
    const blocks = view.querySelectorAll('pre > code');
    expect(blocks[0].className).toBe('hljs language-js');
    expect(blocks[0].querySelector('.hljs-keyword')?.textContent).toBe('const');
    expect(blocks[1].className).toBe('');
    expect(blocks[1].textContent).toBe('plain words\n');
  });

  it('leaves a diagram fence as a code block', async () => {
    const { view } = await show((h) => h.content.set('```mermaid\ngraph TD; Quay-->Ferry;\n```'));
    expect(view.querySelector('pre > code')?.textContent).toBe('graph TD; Quay-->Ferry;\n');
    expect(view.querySelector('svg')).toBeNull();
  });

  it('draws math with KaTeX, styles and MathML intact', async () => {
    const { view } = await show((h) => h.content.set('The root is $$\\sqrt{x}$$ and the half is \\(\\frac{a}{2}\\).'));
    expect(view.querySelectorAll('.katex')).toHaveLength(2);
    expect(view.querySelector('.katex-mathml math msqrt')).not.toBeNull();
    expect(view.querySelector('annotation')?.textContent).toBe('\\sqrt{x}');
    expect(view.querySelector('.katex-html .katex-strut')?.getAttribute('style')).toMatch(/^height:[\d.]+em;vertical-align:-[\d.]+em;$/);
    expect(view.querySelector('.katex-html svg path')?.getAttribute('d')).toMatch(/^M/);
  });

  it('drops raw HTML, as the renderer does, and blanks an unsafe address', async () => {
    const { view } = await show((h) =>
      h.content.set('Before <script>window.pwned = true</script> <b onclick="steal()">bold</b> after.\n\n[trap](javascript:alert(1)) ![pixel](data:image/png;base64,AAAA)'),
    );
    expect(view.querySelector('script, b, [onclick]')).toBeNull();
    expect(view.querySelector('p')?.textContent).toBe('Before window.pwned = true bold after.');
    expect(view.querySelector('a')?.getAttribute('href')).toBe('');
    expect(view.querySelector('img')?.getAttribute('src')).toBe('');
  });

  it('gives a table its scrolling wrapper, a link `qt-link` and inline code `qt-code-inline`, as the full React render does', async () => {
    const { view } = await show((h) =>
      h.content.set(
        '| Port | Tide |\n|:---:|---|\n| North | High |\n\nSee [the almanac](https://example.com/almanac), [the Salon](/salon) and qtap://doc/notes/tides.md then run `wind --clock`.\n\n```\nwind --clock\n```',
      ),
    );
    const table = view.querySelector('table');
    expect(table?.parentElement?.className).toBe('overflow-x-auto');
    expect(table?.parentElement?.parentElement).toBe(view);
    expect(table?.querySelector('th')?.getAttribute('align')).toBe('center');
    const links = [...view.querySelectorAll('a')];
    expect(links.map((link) => [link.getAttribute('href'), link.className, link.getAttribute('target'), link.getAttribute('rel')])).toEqual([
      ['https://example.com/almanac', 'qt-link', '_blank', 'noopener noreferrer'],
      ['/salon', 'qt-link', null, 'noopener noreferrer'],
      ['qtap://doc/notes/tides.md', 'qt-link', null, 'noopener noreferrer'],
    ]);
    expect(view.querySelector('p code')?.className).toBe('qt-code-inline');
    expect(view.querySelector('pre code')?.className).toBe('');
  });
});

describe('qt-markdown-view: the roleplay layer', () => {
  it('wraps the default patterns in the spans the server writes', async () => {
    const { view } = await show((h) =>
      h.content.set('The lamplighter paused. "Good evening," he said. ((be right back)) {What a peculiar fog.} [He tips his hat.]'),
    );
    expect(view.innerHTML).toBe(
      '<p>The lamplighter paused. <span class="qt-chat-dialogue">"Good evening,"</span> he said. ' +
        '<span class="qt-chat-ooc">((be right back))</span> <span class="qt-chat-inner-monologue">{What a peculiar fog.}</span> ' +
        '<span class="qt-chat-narration">[He tips his hat.]</span></p>',
    );
  });

  it('marks a paragraph that is all speech, and a whole-line comment', async () => {
    const { view } = await show((h) => h.content.set('"A whole paragraph of speech."\n\n// stepping out for tea'));
    expect(view.innerHTML).toBe(
      '<p class="qt-chat-dialogue"><span class="qt-chat-dialogue">"A whole paragraph of speech."</span></p>\n' +
        '<p><span class="qt-chat-ooc">// stepping out for tea</span></p>',
    );
  });

  it('leaves code alone', async () => {
    const { view } = await show((h) => h.content.set('He typed `say "hello"` and waited.'));
    expect(view.querySelector('code')?.innerHTML).toBe('say "hello"');
  });

  it('uses the template’s patterns and dialogue detection when given, and redraws when they change', async () => {
    const { view, host, fixture } = await show((h) => {
      h.content.set('+The fog rolled in.+\n\n«Bonsoir, madame.»');
      h.renderingPatterns.set([{ pattern: '\\+[^+]+\\+', className: 'qt-chat-narration' }]);
      h.dialogueDetection.set({ openingChars: ['«'], closingChars: ['»'], className: 'qt-chat-dialogue' });
    });
    expect(view.querySelector('span.qt-chat-narration')?.textContent).toBe('+The fog rolled in.+');
    expect(view.querySelectorAll('p')[1].className).toBe('qt-chat-dialogue');

    host.renderingPatterns.set([{ pattern: '«[^»]+»', className: 'qt-chat-dialogue' }]);
    await drawn(fixture, host, 2);
    expect(view.querySelector('span.qt-chat-narration')).toBeNull();
    expect(view.querySelector('span.qt-chat-dialogue')?.textContent).toBe('«Bonsoir, madame.»');
  });

  it('curls quotes only when asked', async () => {
    const { view, host, fixture } = await show((h) => {
      h.content.set('The sign read "closed" all week.');
      h.renderingPatterns.set([{ pattern: '\\+[^+]+\\+', className: 'qt-chat-narration' }]);
      h.dialogueDetection.set({ openingChars: ['«'], closingChars: ['»'], className: 'qt-chat-dialogue' });
    });
    expect(view.textContent).toBe('The sign read "closed" all week.');
    host.displayQuotes.set(true);
    await drawn(fixture, host, 2);
    expect(view.textContent).toBe('The sign read \u201cclosed\u201d all week.');
  });
});

describe('qt-markdown-view: the order of draws', () => {
  it('redraws when the content changes, firing `rendered` each time', async () => {
    const { view, host, fixture } = await show((h) => h.content.set('first draft'));
    host.content.set('second draft');
    await drawn(fixture, host, 2);
    expect(view.innerHTML).toBe('<p>second draft</p>');
    expect(host.draws).toEqual([view, view]);
  });

  it('drops a render that resolves after a newer draw', async () => {
    const mounted = mount(Host);
    const host = mounted.fixture.componentInstance;
    // The first render is pending (it awaits the pipeline's chunk) when the
    // server's HTML arrives and is placed at once.
    host.content.set('an older draft, still rendering');
    await settle(mounted.fixture);
    expect(host.draws).toHaveLength(0);
    host.html.set('<p>the newer message</p>');
    await drawn(mounted.fixture, host, 1);
    const view = mounted.element.querySelector<HTMLElement>('qt-markdown-view');
    expect(view?.innerHTML).toBe('<p>the newer message</p>');

    await quiet(mounted.fixture);
    expect(view?.innerHTML).toBe('<p>the newer message</p>');
    expect(host.draws).toHaveLength(1);
  });

  it('draws only the last of several quick changes', async () => {
    const { view, host, fixture } = await show((h) => h.content.set('one'));
    for (const text of ['two', 'three', 'four']) {
      host.content.set(text);
      await settle(fixture);
    }
    await drawn(fixture, host, 2);
    await quiet(fixture);
    expect(view.innerHTML).toBe('<p>four</p>');
    expect(host.draws).toHaveLength(2);
  });

  it('does not draw into an element that has gone', async () => {
    const mounted = mount(Host);
    const host = mounted.fixture.componentInstance;
    host.content.set('never seen');
    await settle(mounted.fixture);
    host.shown.set(false);
    await quiet(mounted.fixture);
    expect(host.draws).toHaveLength(0);
  });
});

describe('qt-markdown-view: HTML from the server', () => {
  it('shows it as it is, without rendering the content or dressing it', async () => {
    const { view, host } = await show((h) => {
      h.content.set('# Not this');
      h.html.set('<p>The <a href="https://example.com" rel="noopener noreferrer" target="_blank">ferry</a> left at <code>nine</code>.</p><table><tbody><tr><td>a</td></tr></tbody></table>');
    });
    expect(view.innerHTML).toBe(
      '<p>The <a href="https://example.com" rel="noopener noreferrer" target="_blank">ferry</a> left at <code>nine</code>.</p><table><tbody><tr><td>a</td></tr></tbody></table>',
    );
    expect(host.draws).toEqual([view]);
  });

  it('sanitises it all the same', async () => {
    const { view } = await show((h) =>
      h.html.set(
        '<p onclick="steal()">Tea at four.</p><script>window.pwned = true</script><img src="x" onerror="steal()" alt="">' +
          '<a href="javascript:steal()">trap</a><iframe src="https://example.com"></iframe><style>body{display:none}</style>',
      ),
    );
    expect(view.innerHTML).toBe('<p>Tea at four.</p><img src="x" alt=""><a>trap</a>');
    expect((window as unknown as { pwned?: boolean }).pwned).toBeUndefined();
  });

  it('renders the content once the HTML is withdrawn', async () => {
    const { view, host, fixture } = await show((h) => {
      h.content.set('*rendered here*');
      h.html.set('<p>from the server</p>');
    });
    host.html.set(null);
    await drawn(fixture, host, 2);
    expect(view.innerHTML).toBe('<p><em>rendered here</em></p>');
  });
});

describe('qt-markdown-view: renders that overlap', () => {
  /** Renders that finish when the spec says so, in the order it says. */
  function heldRenders() {
    const finish: Array<() => void> = [];
    const prototype = MarkdownView.prototype as unknown as { render: (content: string) => Promise<DocumentFragment> };
    vi.spyOn(prototype, 'render').mockImplementation(
      (content) =>
        new Promise((resolve) => {
          finish.push(() => {
            const nodes = document.createDocumentFragment();
            nodes.append(content);
            resolve(nodes);
          });
        }),
    );
    return finish;
  }

  afterEach(() => vi.restoreAllMocks());

  it('shows each one that finishes, though the words have moved on: a long reply never stands still', async () => {
    const finish = heldRenders();
    const { fixture, element } = mount(Host);
    const text = () => element.querySelector('qt-markdown-view')?.textContent;
    const host = fixture.componentInstance;
    for (const words of ['One', 'One two', 'One two three']) {
      host.content.set(words);
      fixture.detectChanges();
    }
    const last = finish.length - 1;
    finish[last - 2]();
    await vi.waitFor(() => expect(text()).toBe('One'));
    finish[last]();
    await vi.waitFor(() => expect(text()).toBe('One two three'));
    // One overtaken by a newer never puts the older words back.
    finish[last - 1]();
    await quiet(fixture);
    expect(text()).toBe('One two three');
  });
});
