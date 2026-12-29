import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';

import type { DocumentStore } from '@/lib/groups/group-page';
import { projectVisitedKey } from '@/lib/projects/project-page';
import { queryKeys } from '@/lib/query/keys';

import '../../editor/spec-harness';
import { RichEditor } from '../../editor/rich-editor';
import { QuickHideState, type QuickHideChat } from '../../data/quick-hide';
import { clearBody, settle } from '../../testing/dom';
import { jsonResponse, type RouteAnswer } from '../../testing/query-harness';
import { ContentWidth } from '../../workspace/content-width';
import { ProjectDetail } from './project-detail';
import {
  button,
  buttons,
  character,
  chat,
  dialog,
  mountProspero,
  projectServer,
  stubIntersectionObserver,
  text,
  type,
} from './spec-harness';

let foot: ReturnType<typeof stubIntersectionObserver>;

async function show(routes: Record<string, RouteAnswer>, providers: Parameters<typeof mountProspero>[1] = {}) {
  const bed = await mountProspero(ProjectDetail, { routes, inputs: { projectId: 'p1' }, ...providers });
  await bed.until(() => expect(text(bed.element)).not.toContain('Loading project...'));
  return bed;
}
type Bed = Awaited<ReturnType<typeof show>>;

const headers = (bed: Bed) => [...bed.element.querySelectorAll<HTMLButtonElement>('.qt-collapsible-card-header')];
const header = (bed: Bed, title: string) => headers(bed).find((one) => text(one).startsWith(title))!;
const card = (bed: Bed, title: string) => header(bed, title).closest<HTMLElement>('.qt-collapsible-card')!;
const puts = (bed: Bed) => bed.requests.filter((r) => r.method === 'PUT').map((r) => r.body);
const labelled = <E extends HTMLElement>(label: string) => document.querySelector<E>(`[aria-label="${label}"]`)!;

/** The select a setting's heading names. */
function setting(bed: Bed, heading: string): HTMLSelectElement {
  const title = [...bed.element.querySelectorAll('h4')].find((one) => text(one) === heading)!;
  return bed.element.querySelector<HTMLSelectElement>(`select[aria-labelledby="${title.id}"]`)!;
}

function choose(select: HTMLSelectElement, value: string) {
  select.value = value;
  select.dispatchEvent(new Event('change'));
}

describe('qt-project-detail', () => {
  beforeEach(() => {
    foot = stubIntersectionObserver();
  });
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
    window.localStorage.clear();
  });

  it('says why a project cannot be shown, with a way back', async () => {
    const bed = await show({ 'GET /api/v1/projects/p1': jsonResponse({ error: 'Project not found' }, 404) });
    const closes = vi.fn();
    bed.fixture.componentInstance.closed.subscribe(closes);
    expect(text(bed.element)).toBe('Project not found Back to Projects');
    button('Back to Projects').click();
    expect(closes).toHaveBeenCalledTimes(1);
  });

  it('says when the chats could not be read, and does not say there are none', async () => {
    const server = projectServer();
    server.setChats([chat('a')]);
    const LIST = 'GET /api/v1/projects/p1?action=list-chats&limit=20&offset=0';
    let shut = true;
    const bed = await show({ ...server.routes, [LIST]: (asked) => (shut ? jsonResponse({ error: 'The ledger is shut.' }, 500) : (server.routes[LIST] as (asked: unknown) => unknown)(asked)) });
    await bed.until(() => expect(text(bed.element.querySelector('.qt-alert-error p')!)).toBe('The ledger is shut.'));
    expect(text(bed.element)).not.toContain('No chats in this project yet.');

    shut = false;
    button('Retry').click();
    await bed.until(() => expect(text(bed.element)).toContain('Chat a'));
    expect(bed.element.querySelector('.qt-alert-error')).toBeNull();
  });

  it('opens every card on a first visit and none after, and remembers it', async () => {
    const first = await show(projectServer().routes);
    expect(headers(first).every((one) => one.getAttribute('aria-expanded') === 'true')).toBe(true);
    await settle(first.fixture);
    expect(window.localStorage.getItem(projectVisitedKey('p1'))).toBe('true');
  });

  it('keeps the cards closed on a later visit, each opened by its own header', async () => {
    window.localStorage.setItem(projectVisitedKey('p1'), 'true');
    const bed = await show(projectServer().routes);
    expect(headers(bed).every((one) => one.getAttribute('aria-expanded') === 'false')).toBe(true);
    header(bed, 'Model Behavior').click();
    await settle(bed.fixture);
    expect(headers(bed).filter((one) => one.getAttribute('aria-expanded') === 'true')).toEqual([header(bed, 'Model Behavior')]);
  });

  it('saves the header alone, and an unsaved draft of the instructions outlives it and a refetch (#170)', async () => {
    const server = projectServer();
    const bed = await show(server.routes);
    const editor = bed.fixture.debugElement.query(By.directive(RichEditor)).componentInstance as RichEditor;
    expect(editor.getMarkdown()).toBe('Mind the tide.');
    editor.prependText('Bring a lamp.');
    await settle(bed.fixture);

    button('Edit').click();
    await settle(bed.fixture);
    type(labelled<HTMLInputElement>('Project name'), 'The Night Almanac');
    type(labelled<HTMLInputElement>('Project description'), '');
    button('Save', bed.element.querySelector<HTMLElement>('.border-b')!).click();
    await bed.until(() => expect(bed.toasts()).toEqual(['Project updated!']));
    expect(puts(bed)).toEqual([{ name: 'The Night Almanac', description: null, icon: null, iconSvg: null }]);
    expect(bed.element.querySelector('h1')!.textContent).toBe('The Night Almanac');

    server.change({ instructions: 'Written elsewhere' });
    await bed.client.invalidateQueries({ queryKey: queryKeys.projects.detail('p1') });
    await settle(bed.fixture);
    expect(editor.getMarkdown()).toContain('Bring a lamp.');
    const save = button('Save', card(bed, 'Project Settings'));
    save.click();
    await bed.until(() => expect(puts(bed)).toHaveLength(2));
    expect(puts(bed)[1]).toEqual({ instructions: editor.getMarkdown() });
    await bed.until(() => expect(save.disabled).toBe(true));
    expect(bed.toasts()).toContain('Project instructions saved');
  });

  it('throws an edit of the header away on Cancel', async () => {
    const bed = await show(projectServer().routes);
    button('Edit').click();
    await settle(bed.fixture);
    type(labelled<HTMLInputElement>('Project name'), 'Something else');
    button('Cancel').click();
    await settle(bed.fixture);
    button('Edit').click();
    await settle(bed.fixture);
    expect(labelled<HTMLInputElement>('Project name').value).toBe('The Harbour Almanac');
  });

  it('shows the server’s refusal of an SVG beside its box', async () => {
    const refusal = { error: 'That SVG has a script in it', details: { code: 'INVALID_SVG' } };
    const bed = await show({ ...projectServer().routes, 'PUT /api/v1/projects/p1': jsonResponse(refusal, 400) });
    button('Edit').click();
    await settle(bed.fixture);
    button('Save', bed.element.querySelector<HTMLElement>('.border-b')!).click();
    await bed.until(() => expect(text(bed.element)).toContain(refusal.error));
    // Still editing, to be put right.
    expect(labelled('Project name')).not.toBeNull();
  });

  it('saves each setting as it is chosen, and says so', async () => {
    const bed = await show(projectServer().routes);
    await bed.until(() => expect(setting(bed, 'Default Image Profile').options).toHaveLength(2));
    await bed.until(() => expect(setting(bed, 'Inline Brahma Engine').options).toHaveLength(2));
    await bed.until(() => expect(setting(bed, 'Web Search Provider').options).toHaveLength(2));
    expect(setting(bed, 'Default Image Profile').options[1].textContent!.trim()).toBe('Etchings (OPENAI / inkwell)');
    const steps: [string, string, object, string][] = [
      ['Agent Mode', 'enabled', { defaultAgentModeEnabled: true }, 'Agent mode enabled by default for project'],
      ['Agent Mode', 'inherit', { defaultAgentModeEnabled: null }, 'Agent mode set to inherit from global/character'],
      ['Answer Confirmation', 'OFF', { answerConfirmationOverride: 'OFF' }, 'Answer confirmation disabled by default for project'],
      ['Default Roleplay Template', 't1', { defaultRoleplayTemplateId: 't1' }, 'Default roleplay template set for project'],
      ['Inline Brahma Engine', 'cp1', { brahmaConnectionProfileId: 'cp1' }, 'Inline Brahma engine set for project'],
      ['Inline Brahma Engine', '', { brahmaConnectionProfileId: null }, 'Inline Brahma engine set to inherit from global'],
      ['Web Search Provider', 'WIRE', { webSearchProviderName: 'WIRE' }, 'Web search provider set for project'],
      ['Avatar Generation', 'disabled', { defaultAvatarGenerationEnabled: false }, 'Avatar generation disabled by default for project'],
      ['Default Image Profile', 'i1', { defaultImageProfileId: 'i1' }, 'Default image profile set for project'],
      ['Announce Lantern Images to Characters', 'enabled', { defaultAlertCharactersOfLanternImages: true }, 'Lantern image announcements enabled by default for project'],
      ['Story Backgrounds', 'latest_chat', { backgroundDisplayMode: 'latest_chat' }, 'Background set to latest chat background'],
    ];
    for (const [heading, value, patch, said] of steps) {
      choose(setting(bed, heading), value);
      await bed.until(() => expect(bed.toasts()).toContain(said));
      expect(puts(bed).at(-1)).toEqual(patch);
      expect(setting(bed, heading).value).toBe(value);
    }
    expect(text(bed.element)).toContain('Shows the most recent background from any chat in this project.');
  });

  it('says what each setting does, in React’s words', async () => {
    const bed = await show(projectServer().routes);
    const words = text(bed.element).replace(/ (?=[?:.,])/g, '');
    for (const sentence of [
      "Vet looked-up answers in this project's chats against what the character actually knew this turn. On enables it for every chat here; individual chats may still overrule.",
      "in this project's chats. Leave on inherit to use the engine named under Settings → Games & Tools → Brahma Console.",
      "tool sends its queries through in this project's chats. A chat may name its own; leave on inherit to use the one named under Settings → Games & Tools → Web Search Provider. Should it lack a key or fail, the next in line is tried. A profile's native web search ignores this.",
      "Image generation profile for new chats in this project. Overrides both the global default and character defaults, and paints the story backgrounds of any chat here that has no profile of its own, ahead of the Story Backgrounds card's choice.",
    ]) {
      expect(words).toContain(sentence);
    }
  });

  it('puts a select back when its save is refused', async () => {
    const bed = await show({
      ...projectServer({ defaultAgentModeEnabled: false }).routes,
      'PUT /api/v1/projects/p1': jsonResponse({ error: 'Not today' }, 500),
    });
    choose(setting(bed, 'Agent Mode'), 'enabled');
    await bed.until(() => expect(bed.toasts()).toEqual(['Not today']));
    expect(setting(bed, 'Agent Mode').value).toBe('disabled');
    await bed.until(() => expect(setting(bed, 'Web Search Provider').options).toHaveLength(2));
    choose(setting(bed, 'Web Search Provider'), 'WIRE');
    await bed.until(() => expect(puts(bed)).toHaveLength(2));
    await settle(bed.fixture);
    expect(setting(bed, 'Web Search Provider').value).toBe('');
  });

  it('says how many tools a new chat starts without, and follows a change made elsewhere', async () => {
    const server = projectServer({ defaultDisabledTools: ['a', 'b'], defaultDisabledToolGroups: ['g'] });
    const bed = await show(server.routes);
    expect(text(card(bed, 'Model Behavior'))).toContain('Default Tool Settings 2 tools disabled, 1 group disabled Configure');
    server.change({ defaultDisabledTools: [], defaultDisabledToolGroups: [] });
    await bed.client.invalidateQueries({ queryKey: queryKeys.projects.detail('p1') });
    await bed.until(() => expect(text(card(bed, 'Model Behavior'))).toContain('All tools enabled'));
  });

  it('keeps the roster by hand: a character is added from the picker and removed on the card', async () => {
    // The other cards stay shut: the Inventory's own container select reads the characters too.
    window.localStorage.setItem(projectVisitedKey('p1'), 'true');
    const roster = [{ id: 'c1', name: 'Ada', chatCount: 1 }];
    const bed = await show({
      ...projectServer({ characterRoster: [...roster, ...roster] }).routes,
      'GET /api/v1/characters': {
        characters: [character({ id: 'c3', name: 'Zuleika', title: 'Pilot' }), character({ id: 'c2', name: 'Bertram' }), character({ id: 'c1', name: 'Ada' })],
      },
    });
    const asked = () => bed.requests.some((r) => r.url === '/api/v1/characters');
    expect(text(header(bed, 'Characters'))).toBe('Characters 1 character in roster');
    header(bed, 'Characters').click();
    await settle(bed.fixture);
    expect(asked()).toBe(false);

    button('Add character').click();
    await bed.until(() => expect(card(bed, 'Characters').querySelectorAll('li')).toHaveLength(2));
    expect([...card(bed, 'Characters').querySelectorAll('li')].map(text)).toEqual(['B Bertram Add', 'Z Zuleika Pilot Add']);
    expect(document.activeElement).toBe(labelled('Search characters to add'));
    type(labelled<HTMLInputElement>('Search characters to add'), 'pilot');
    await settle(bed.fixture);
    expect([...card(bed, 'Characters').querySelectorAll('li')].map(text)).toEqual(['Z Zuleika Pilot Add']);
    type(labelled<HTMLInputElement>('Search characters to add'), 'nobody');
    await settle(bed.fixture);
    expect(text(card(bed, 'Characters'))).toContain('No characters match.');
    type(labelled<HTMLInputElement>('Search characters to add'), 'bert');
    await settle(bed.fixture);
    card(bed, 'Characters').querySelector<HTMLButtonElement>('li button')!.click();
    await bed.until(() => expect(text(header(bed, 'Characters'))).toBe('Characters 2 characters in roster'));
    expect(bed.toasts()).toEqual(['Character added to the roster']);

    button('Remove Ada from roster').click();
    await bed.until(() => expect(buttons('Remove Ada from roster')).toHaveLength(0));
    expect(bed.toasts()).toContain('Character removed from the roster');
  });

  it('opens the roster to everyone, which puts its editing away', async () => {
    const bed = await show(projectServer().routes);
    const toggle = () => labelled<HTMLButtonElement>('Allow Any Character');
    expect(toggle().getAttribute('aria-checked')).toBe('false');
    expect(text(card(bed, 'Characters'))).toContain('Until someone is added, no character may use the project files');
    toggle().click();
    await bed.until(() => expect(toggle().getAttribute('aria-checked')).toBe('true'));
    expect(puts(bed)).toEqual([{ allowAnyCharacter: true }]);
    expect(bed.toasts()).toEqual(['Every character may now use the project files and wardrobe']);
    expect(buttons('Add character')).toHaveLength(0);
    expect(text(header(bed, 'Characters'))).toBe('Characters Open to every character');
  });

  it('leaves out who and what quick-hide hides', async () => {
    const server = projectServer({ characterRoster: [{ id: 'c1', name: 'Ada', chatCount: 1, tags: ['secret'] }] });
    server.setChats([chat('1'), chat('2', { participants: [{ id: 'c1', name: 'Ada', tags: ['secret'] }] }), chat('3', { conciergeState: 'unmoderated' })]);
    const bed = await show(server.routes, {
      providers: [
        {
          provide: QuickHideState,
          useValue: {
            shouldHideByIds: (tags?: string[]) => !!tags?.includes('secret'),
            shouldHideChat: ({ characterTags, conciergeState }: QuickHideChat) =>
              !!characterTags?.includes('secret') || conciergeState === 'unmoderated',
          },
        },
      ],
    });
    expect(text(card(bed, 'Characters'))).toContain('No visible characters (some may be hidden).');
    await bed.until(() => expect(text(bed.element)).toContain('Chats (1)'));
  });

  it('edits the project’s own house style, from its own files', async () => {
    const bed = await show(projectServer().routes);
    const editor = (label: string) => card(bed, 'Image Generation').querySelector<HTMLElement>(`[role="textbox"][aria-label="${label}"]`);
    await bed.until(() => expect(editor('Default Character Aesthetic')?.textContent).toContain('Long faces, quiet hands.'));
    expect(editor('Default Image Aesthetic')?.textContent?.trim()).toBe('');
  });

  it('counts the project’s scenarios and offers them for editing', async () => {
    const bed = await show({
      ...projectServer().routes,
      'GET /api/v1/projects/p1/scenarios': {
        scenarios: [{ path: 'Scenarios/quay.md', filename: 'quay', name: 'The Quayside', isDefault: false, body: 'Fog.' }],
        warnings: [],
      },
    });
    await bed.until(() => expect(text(header(bed, 'Scenarios'))).toBe('Scenarios (1) Reusable starting scenes for new chats in this project'));
    expect(text(card(bed, 'Scenarios'))).toContain('The Quayside');
    expect(bed.client.getQueryData(queryKeys.scenarios.project('p1', false))).toBeDefined();
  });

  it('counts the project’s own garments, and reads the archived ones when asked', async () => {
    const coat = { id: 'w1', title: 'Harbour Coat', types: ['top'], componentItemIds: [], isDefault: false, archivedAt: null };
    const bed = await show({
      ...projectServer().routes,
      'GET /api/v1/projects/p1/wardrobe': { wardrobeItems: [coat] },
      'GET /api/v1/projects/p1/wardrobe?includeArchived=true': { wardrobeItems: [coat, { ...coat, id: 'w2', title: 'Old Coat', archivedAt: '2026-01-02T00:00:00.000Z' }] },
    });
    await bed.until(() => expect(text(header(bed, 'Wardrobe'))).toBe('Wardrobe (1) Shared garments every character in this project can wear'));
    expect(text(card(bed, 'Wardrobe'))).toContain('Harbour Coat');
    [...card(bed, 'Wardrobe').querySelectorAll('label')].find((one) => /archived/i.test(text(one)))!.querySelector('input')!.click();
    await bed.until(() => expect(text(header(bed, 'Wardrobe'))).toContain('Wardrobe (2)'));
  });

  it('links a store', async () => {
    const store: DocumentStore = { id: 's1', name: 'Tide tables', mountType: 'database', fileCount: 1, totalSizeBytes: 2048, enabled: true };
    let linked: DocumentStore[] = [];
    const bed = await show({
      ...projectServer().routes,
      'GET /api/v1/mount-points': { mountPoints: [store] },
      'GET /api/v1/projects/p1/mount-points': () => ({ mountPoints: linked, officialMountPointId: null }),
      'POST /api/v1/projects/p1/mount-points': () => ((linked = [store]), { success: true }),
    });
    await bed.until(() => expect(button('Link Document Store').disabled).toBe(false));
    button('Link Document Store').click();
    await settle(bed.fixture);
    choose(labelled<HTMLSelectElement>('Document store to link'), 's1');
    await settle(bed.fixture);
    button('Link').click();
    await bed.until(() => expect(text(header(bed, 'The Scriptorium'))).toBe('The Scriptorium 1 store linked'));
    expect(text(card(bed, 'The Scriptorium'))).toContain('1 file • 2.0 KB');
  });

  it('counts the files of the project’s own store and browses them in a dialog', async () => {
    const bed = await show({
      ...projectServer().routes,
      'GET /api/v1/projects/p1/mount-points': { mountPoints: [{ id: 's1', name: 'Own' }], officialMountPointId: 's1' },
      'GET /api/v1/mount-points/s1': { mountPoint: { id: 's1', name: 'Own', mountType: 'database' } },
      'GET /api/v1/mount-points/s1/files': { files: [], folders: [] },
    });
    await bed.until(() => expect(text(header(bed, 'Files'))).toBe('Files 0 files'));
    button('Browse All Files').click();
    await bed.until(() => expect(text(dialog()!.querySelector('h2'))).toBe('Project Files'));
    button('Close', dialog()!).click();
    await bed.until(() => expect(dialog()).toBeNull());
  });

  it('says so when the project has no store of its own', async () => {
    const bed = await show(projectServer().routes);
    await bed.until(() => expect(text(header(bed, 'Files'))).toBe('Files No document store of its own'));
  });

  it('counts the entries of the project’s Atlas', async () => {
    const bed = await show({
      ...projectServer().routes,
      'GET /api/v1/projects/p1/atlas': { entries: [{ id: 'a1', name: 'The Lightship', aliases: [], origin: { tier: 'project' } }] },
    });
    await bed.until(() => expect(text(header(bed, 'The Atlas'))).toContain('The Atlas (1)'));
  });

  it('counts the disguises on the project’s own shelf', async () => {
    const disguise = { id: 'd1', name: 'The Harbour Master', aliases: [], archived: false, origin: { scope: 'project', id: 'p1', name: 'The Harbour Almanac' } };
    const bed = await show({ ...projectServer().routes, 'GET /api/v1/projects/p1/disguises': { disguises: [disguise] } });
    await bed.until(() => expect(text(header(bed, 'Disguises'))).toContain('Disguises (1)'));
    expect(text(card(bed, 'Disguises'))).toContain('The Harbour Master');
  });

  it('sets the chats in two columns while the wide layout is on', async () => {
    const server = projectServer();
    server.setChats([chat('1')]);
    const bed = await show(server.routes);
    await bed.until(() => expect(bed.element.querySelectorAll('.chat-card')).toHaveLength(1));
    const grid = () => bed.element.querySelector('.chat-card')!.parentElement!;
    expect(grid().classList.contains('xl:grid-cols-2')).toBe(false);
    TestBed.inject(ContentWidth).setWidth(true);
    await settle(bed.fixture);
    expect(grid().classList.contains('xl:grid-cols-2')).toBe(true);
  });

  it('puts the collage before the project’s own picture', async () => {
    vi.stubGlobal(
      'Image',
      class {
        onload: (() => void) | null = null;
        set src(_url: string) {
          queueMicrotask(() => this.onload?.());
        }
      },
    );
    const collage = { enabled: true, available: true, count: 9, refreshMinutes: 5, url: '/collage.webp' };
    const bed = await show({
      ...projectServer({ backgroundDisplayMode: 'latest_chat' }).routes,
      'GET /api/v1/settings/chat': { dynamicBackgrounds: { enabled: true } },
      'GET /api/v1/projects/p1?action=get-background': { backgroundUrl: '/files/tide.webp' },
      'GET /api/v1/system/dynamic-backgrounds?scope=project&orientation=landscape&id=p1': collage,
    });
    const page = bed.element.querySelector<HTMLElement>('.qt-page-container')!;
    await bed.until(() => expect(page.style.getPropertyValue('--story-background-url')).toBe("url('/collage.webp')"));
  });

  it('puts the project’s picture behind the page', async () => {
    const bed = await show({
      ...projectServer({ backgroundDisplayMode: 'latest_chat' }).routes,
      'GET /api/v1/projects/p1?action=get-background': { backgroundUrl: '/files/tide.webp' },
    });
    const page = bed.element.querySelector<HTMLElement>('.qt-page-container')!;
    await bed.until(() => expect(page.style.getPropertyValue('--story-background-url')).toBe("url('/files/tide.webp')"));
  });

  it('reads the chats a page at a time as the foot comes into view, and reads them again when one is taken out', async () => {
    const server = projectServer();
    server.setChats(Array.from({ length: 23 }, (_, i) => chat(String(i))));
    const bed = await show(server.routes);
    await bed.until(() => expect(text(bed.element)).toContain('Chats (20)'));
    button('Load more');
    foot.reachFoot();
    await bed.until(() => expect(text(bed.element)).toContain('Chats (23)'));
    expect(text(bed.element)).toContain('All chats loaded');

    buttons('Remove from project')[3].click();
    await bed.until(() => expect(text(bed.element)).toContain('Chats (22)'));
    expect(bed.toasts()).toEqual(['Chat removed from project']);
    expect(bed.requests.find((r) => r.method === 'DELETE')!.body).toEqual({ chatId: '3' });
  });

  it('invites a first chat', async () => {
    const bed = await show(projectServer().routes);
    await bed.until(() => expect(text(bed.element)).toContain('No chats in this project yet.'));
    const links = [...bed.element.querySelectorAll('a')].filter((a) => a.getAttribute('href') === '/salon/new?projectId=p1').map(text);
    expect(links).toEqual(['New Chat', 'New Chat', 'Start a new chat']);
  });
});
