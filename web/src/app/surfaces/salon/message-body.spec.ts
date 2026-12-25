import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { MentionChipData } from '@/lib/ui/salon/mention-chips';

import { clearBody } from '../../testing/dom';
import { IMAGES_HIDDEN } from '../../ui/avatar';
import { DOCUMENT_EMBEDS } from '../library/doors';
import { WorkspaceTabRef } from '../../workspace/workspace-tab';
import { MessageBody } from './message-body';
import { SALON_PROVIDERS } from './salon-session';
import { SalonServer, connectSession, openSalon } from './testing';

@Component({
  selector: 'qt-body-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageBody],
  template: `<qt-message-body [content]="content()" [renderedHtml]="html()" [mentions]="mentions()" [streaming]="streaming()" diagramStyle="handDrawn" />`,
  providers: SALON_PROVIDERS,
})
class BodyHost {
  readonly session = connectSession();
  readonly content = signal(start.content);
  readonly html = signal<string | null>(start.html ?? null);
  readonly mentions = signal<MentionChipData[]>([]);
  readonly streaming = signal(start.streaming ?? false);
}

let start: { content: string; html?: string; streaming?: boolean } = { content: '' };

async function draw(given: typeof start, { hidden = false, embed = vi.fn(() => () => {}) } = {}) {
  start = given;
  new SalonServer();
  const salon = await openSalon(BodyHost, [
    { provide: IMAGES_HIDDEN, useValue: () => hidden },
    { provide: WorkspaceTabRef, useValue: { id: 'tab-1' } },
    { provide: DOCUMENT_EMBEDS, useValue: embed, multi: true },
  ]);
  const body = () => salon.element.querySelector<HTMLElement>('.qt-chat-message-content')!;
  await salon.until(() => expect(body()?.childNodes.length).toBeGreaterThan(0));
  return { ...salon, body, embed };
}

const thing = (text: string): MentionChipData => ({ kind: 'thing', entryId: 'a', text, card: { name: 'Blue Yacht', aliases: [], origin: { scope: 'general' } } }) as unknown as MentionChipData;

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a message’s words', () => {
  it('open links to other sites in their own window, and the app’s own in place', async () => {
    const { body } = await draw({ content: '[away](https://example.com) and [here](/aurora) and `code`' });
    const [away, here] = body().querySelectorAll('a');
    expect([away.target, away.rel, away.className]).toEqual(['_blank', 'noopener noreferrer', 'qt-link']);
    expect([here.getAttribute('target'), here.className]).toEqual([null, 'qt-link']);
    expect(body().querySelector('code')?.className).toContain('qt-code-inline');
  });

  it('are marked as not drawn until they are, for whoever measures their row', async () => {
    // The words on the page as the mark is put on, and as it is taken away.
    const words: string[] = [];
    const marks = new MutationObserver((records) => records.forEach(({ target }) => words.push(target.textContent ?? '')));
    marks.observe(document.body, { subtree: true, attributeFilter: ['data-undrawn'] });
    const { element, until } = await draw({ content: 'At nine.' });
    await until(() => expect(words).toEqual(['', expect.stringContaining('At nine.')]));
    marks.disconnect();
    expect(element.querySelector('[data-undrawn]')).toBeNull();
  });

  it('never let markup in a message run', async () => {
    const { body } = await draw({ content: 'Hello <img src=x onerror="window.ran = true"> <script>window.ran = true</script>[x](javascript:alert(1))' });
    expect(body().querySelector('script')).toBeNull();
    expect(body().innerHTML).not.toContain('onerror="');
    expect(body().innerHTML).not.toContain('href="javascript:');
    expect((window as unknown as { ran?: boolean }).ran).toBeUndefined();
  });

  it('give a code block a button that copies it, without its last line break', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    const { body, until } = await draw({ content: '```js\nconst tea = 1;\n```' });
    const copy = body().querySelector<HTMLButtonElement>('.qt-code-block-container button')!;
    copy.click();
    await until(() => expect(copy.title).toBe('Copied!'));
    expect(writeText).toHaveBeenCalledWith('const tea = 1;');
  });

  it('hide every image while images are hidden, those in the server’s HTML too', async () => {
    const { body } = await draw({ content: '![a map](/map.png)', html: '<p><img src="/map.png" alt="a map"></p>' }, { hidden: true });
    expect(body().querySelector('img')).toBeNull();
    expect(body().textContent).toContain('a map');
  });

  it('show the server’s HTML where there is any, and draw the Markdown when a name in it has a chip', async () => {
    const { body, host, until } = await draw({ content: 'By the boat.', html: '<p>By <em class="server">the boat</em>.</p>' });
    expect(body().querySelector('em')).not.toBeNull();
    host.mentions.set([thing('the boat')]);
    await until(() => expect(body().querySelector('[role="button"]')?.textContent).toBe('the boat'));
    expect(body().querySelector('em')).toBeNull();
    host.mentions.set([]);
    host.html.set(null);
    await until(() => expect(body().querySelector('[role="button"]')).toBeNull());
    expect(body().textContent?.trim()).toBe('By the boat.');
  });

  it('put no chip in the server’s HTML while the Markdown that replaces it is on its way', async () => {
    const { body, host, until } = await draw({ content: 'By the boat.', html: '<p class="server">By the boat.</p>' });
    const placed: boolean[] = [];
    const watch = new MutationObserver(() => {
      if (body().querySelector('[role="button"]')) placed.push(body().querySelector('.server') !== null);
    });
    watch.observe(body(), { childList: true, subtree: true });
    host.mentions.set([thing('the boat')]);
    await until(() => expect(body().querySelector('[role="button"]')).not.toBeNull());
    await until(() => expect(placed.length).toBeGreaterThan(0));
    watch.disconnect();
    expect(placed).not.toContain(true);
  });

  it('keep a chip in place when the same names are read again', async () => {
    const { body, host, fixture, until } = await draw({ content: 'By the boat, at last.' });
    host.mentions.set([thing('the boat')]);
    await until(() => expect(body().querySelector('[role="button"]')).not.toBeNull());
    const chip = body().querySelector('[role="button"]');
    host.mentions.set([thing('the boat')]);
    await fixture.whenStable();
    expect(body().querySelector('[role="button"]')).toBe(chip);
    host.mentions.set([thing('at last')]);
    await until(() => expect(body().querySelector('[role="button"]')?.textContent).toBe('at last'));
  });

  it('hand an embed the tab they are drawn in, which says whose chat a link belongs to', async () => {
    const asked: Array<string | null> = [];
    await draw({ content: 'See [it](qtap://project/a.md).' }, {
      embed: vi.fn(() => {
        asked.push(inject(WorkspaceTabRef, { optional: true })?.id ?? null);
        return () => {};
      }),
    });
    expect(asked).toEqual(['tab-1']);
  });

  it('draw a qtap address, written bare or as a link, as a mark until its target is found', async () => {
    const { body, until } = await draw({ content: 'See [the *map*](qtap://project/a.md), qtap://project/b.md or [this](qtap://).' });
    await until(() => expect(body().querySelectorAll('.qt-qtap-doc--inert')).toHaveLength(2));
    const marks = [...body().querySelectorAll<HTMLElement>('.qt-qtap-doc--inert')];
    expect(marks.map((mark) => [mark.dataset['href'], mark.textContent])).toEqual([
      ['qtap://project/a.md', 'the map'],
      ['qtap://project/b.md', 'qtap://project/b.md'],
    ]);
    expect(body().querySelector('a')).toBeNull();
    expect(body().textContent).toContain('or this.');
  });

  it('leave links and diagrams to their lanes, once the words have all come', async () => {
    const undo = vi.fn();
    const embed = vi.fn(() => undo);
    const { host, until, fixture } = await draw({ content: 'Still', streaming: true }, { embed });
    expect(embed).not.toHaveBeenCalled();
    host.content.set('Still coming.');
    host.streaming.set(false);
    await until(() => expect(embed).toHaveBeenCalled());
    fixture.destroy();
    expect(undo).toHaveBeenCalled();
  });

  it('leave a diagram to the embed, in its author’s hand: no frame about it, and its label for a linked one', async () => {
    const embed = vi.fn(() => () => {});
    const { body, host, until } = await draw(
      { content: '```dot\ndigraph { A }\n```\n\n![the plan](qtap://Shed/plan.mmd)\n\n![a map](/map.png)' , streaming: true },
      { embed },
    );
    // Half written, it is code like any other.
    await until(() => expect(body().querySelectorAll('.qt-code-block-container pre')).toHaveLength(1));
    host.content.update((content) => `${content}\n\nThere.`);
    host.streaming.set(false);
    await until(() => expect(embed).toHaveBeenCalledWith(expect.any(HTMLElement), null, 'handDrawn'));
    expect(body().querySelector('.qt-code-block-container')).toBeNull();
    expect(body().querySelector('pre')?.textContent).toContain('digraph');
    const mark = body().querySelector<HTMLElement>('.qt-diagram-link-block > .qt-diagram-link--unread');
    expect([mark?.dataset['href'], mark?.textContent]).toEqual(['qtap://Shed/plan.mmd', 'the plan']);
    expect([...body().querySelectorAll('img')].map((image) => image.alt)).toEqual(['a map']);
  });
});
