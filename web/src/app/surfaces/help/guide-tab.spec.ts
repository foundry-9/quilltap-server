import { TestBed } from '@angular/core/testing';

import { HELP_CATEGORIES } from '@/lib/help-guide/categories';

import { clearBody } from '../../testing/dom';
import { DOCUMENT_EMBEDS } from '../library/doors';
import { HelpGuideTab } from './guide-tab';
import { HelpState } from './help-state';
import { buttonNamed, configureHelp, mountHelp, seen, server, type, type Answer } from './testing';

const page = (content: string) => ({ document: { title: 'Page', content } });
const SETTINGS = page(
  [
    '---\nurl: /settings\n---\n',
    '# Settings\n',
    '> **[Open this page in Quilltap](/settings)**\n',
    'Press `Save`. See [Characters](characters.md) or [the site](https://example.com/a#b).\n',
    '```\na block\n```\n',
    'Euler: $$e^{i\\pi}$$ and <b>raw</b>.\n',
    '## In-Chat Navigation\n\n`help_navigate(url: "/settings")`\n',
    '## Related Pages\n\n- [Homepage](homepage.md)\n',
  ].join('\n'),
);

let scrolled: Array<[number, number]>;
beforeEach(() => {
  scrolled = [];
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.scrollTo = function (this: Element, x?: ScrollToOptions | number, y?: number) {
    scrolled.push([x as number, y as number]);
  };
});
afterEach(() => {
  clearBody();
  localStorage.clear();
  vi.unstubAllGlobals();
});

const topics = () => [...document.querySelectorAll('.qt-help-guide-topic')].map((topic) => topic.textContent?.replace(/\s+/g, ' ').trim());
const reader = () => document.querySelector('.qt-help-guide-reader');
const heading = () => reader()?.querySelector('h1')?.textContent;
const back = () => document.querySelector<HTMLButtonElement>('.qt-help-guide-back')!;
const category = (slug: string) => HELP_CATEGORIES.find((one) => one.documents.includes(slug))!.label;

async function guide(routes: Record<string, Answer> = {}, here = '/', embeds: unknown[] = []) {
  const answering = server({
    'GET /api/v1/help-docs/settings': SETTINGS,
    'GET /api/v1/help-docs/characters': page('# Characters\n\nPeople.'),
    'GET /api/v1/help-docs/homepage': page('# Homepage\n\nHome.'),
    ...routes,
  });
  const { openTab } = configureHelp();
  for (const embed of embeds) TestBed.overrideProvider(DOCUMENT_EMBEDS, { useValue: [embed] });
  const help = TestBed.inject(HelpState);
  help.reportWorkspacePageUrl(here);
  const mounted = await mountHelp(HelpGuideTab);
  return { ...answering, ...mounted, help, openTab };
}
const list = () => seen(() => buttonNamed(`${category('homepage')}(1)`));

describe('the Guide', () => {
  it('opens on the category of the page in front, with that page first and marked', async () => {
    await guide({}, '/aurora');
    await list();
    expect(buttonNamed(`${category('characters')}(2)`).getAttribute('aria-expanded')).toBe('true');
    expect(buttonNamed(`${category('homepage')}(1)`).getAttribute('aria-expanded')).toBe('false');
    expect(topics()).toEqual(['Characters', 'Creating Characters']);
    expect(document.querySelector('.qt-help-guide-topic-active')?.textContent?.trim()).toBe('Characters');
    buttonNamed(`${category('homepage')}(1)`).click();
    await seen(() => expect(topics()).toContain('Homepage'));
    // It welcomes only someone with few chats.
    expect(document.querySelector('.qt-help-welcome-card')).toBeNull();
  });

  it('welcomes a newcomer, whose links open their pages', async () => {
    await guide({ 'GET /api/v1/help-docs?action=chat-count': { count: 2 }, 'GET /api/v1/help-docs/chats': page('# Chats Overview') });
    (await seen(() => buttonNamed('Chats Overview'))).click();
    await seen(() => expect(heading()).toBe('Chats Overview'));
    expect(back().textContent?.trim()).toBe(category('chats'));
  });

  it('matches titles at once, and the pages’ words when the server has said', async () => {
    const { to } = await guide({
      'GET /api/v1/help-docs?action=search&q=home': { matches: [{ slug: 'settings', snippet: '…at home…' }] },
    });
    await list();
    const search = document.querySelector<HTMLInputElement>('input[aria-label="Search help topics"]')!;
    type(search, 'home');
    await seen(() => expect(topics()).toEqual(['Homepage']));
    await seen(() => expect(topics()).toEqual(['Homepage', 'Settings …at home…']));
    expect(to('GET /api/v1/help-docs?action=search&q=home')).toHaveLength(1);

    // What was found for the last words does not answer for these.
    type(search, 'homez');
    await seen(() => expect(topics()).toEqual([]));
    expect(document.body.textContent).toContain('No topics match “homez”');
    buttonNamed('Clear search').click();
    await seen(() => expect(search.value).toBe(''));
    expect(document.activeElement).toBe(search);
  });

  it('opens a page asked for, again after Back, and another over it', async () => {
    const { help } = await guide();
    help.openHelpTopic('settings');
    await seen(() => expect(heading()).toBe('Settings'));
    expect(back().textContent?.trim()).toBe(category('settings'));
    back().click();
    await list();
    expect(reader()).toBeNull();
    help.openHelpTopic('settings');
    await seen(() => expect(heading()).toBe('Settings'));
    help.openHelpTopic('characters');
    await seen(() => expect(heading()).toBe('Characters'));
    back().click();
    await list();
  });

  it('calls Back “Guide” from a page no category lists, and says when a page is not there', async () => {
    const { help, table } = await guide();
    table['GET /api/v1/help-docs/taboo'] = () => new Response('{}', { status: 500 });
    help.openHelpTopic('nowhere');
    await seen(() => expect(document.body.textContent).toContain('Document not found'));
    help.openHelpTopic('taboo');
    await seen(() => expect(document.body.textContent).toContain('Failed to load document'));
    expect(back().textContent?.trim()).toBe('Guide');
  });
});

describe('the reader', () => {
  it('draws the page for a person: without what is for the characters, its links as buttons', async () => {
    const { help, openTab } = await guide();
    help.openHelpTopic('settings');
    await seen(() => expect(heading()).toBe('Settings'));
    const text = reader()!.textContent!;
    expect(text).not.toContain('url: /settings');
    expect(text).not.toContain('In-Chat Navigation');
    expect(text).toContain('Related Pages');
    expect(text).toContain('<b>raw</b>');
    expect(reader()!.querySelector('.katex')).not.toBeNull();
    expect(reader()!.querySelector('p code')?.className).toBe('qt-help-guide-inline-code');
    expect(reader()!.querySelector('pre')?.className).toBe('qt-help-guide-code-block');
    const site = reader()!.querySelector('a')!;
    expect([site.getAttribute('href'), site.target, site.rel]).toEqual(['https://example.com/a#b', '_blank', 'noopener noreferrer']);

    const open = buttonNamed('Open this page in Quilltap');
    expect(open.className).toBe('qt-help-guide-page-link');
    open.click();
    expect(openTab.mock.lastCall?.[0]).toBe('settings');
  });

  it('turns to a page linked to, and comes back to the same place', async () => {
    const { help } = await guide();
    help.openHelpTopic('settings');
    await seen(() => expect(heading()).toBe('Settings'));
    expect(scrolled.at(-1)).toEqual([0, 0]);
    Object.defineProperty(reader()!, 'scrollTop', { value: 340, configurable: true });
    buttonNamed('Characters', reader()!).click();
    await seen(() => expect(heading()).toBe('Characters'));
    expect(scrolled.at(-1)).toEqual([0, 0]);
    back().click();
    await seen(() => expect(heading()).toBe('Settings'));
    expect(scrolled.at(-1)).toEqual([0, 340]);
    back().click();
    await list();
  });

  it('hands the drawn page to whoever draws what it embeds, and takes it back', async () => {
    const undo = vi.fn();
    const embed = vi.fn(() => undo);
    const { help } = await guide({}, '/', [embed]);
    help.openHelpTopic('settings');
    await seen(() => expect(embed).toHaveBeenCalledWith(reader(), null));
    back().click();
    await list();
    expect(undo).toHaveBeenCalledTimes(1);
  });
});
