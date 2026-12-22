import { signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';

import { NAV_GROUPS, NAV_PINNED, NAV_PROFILE, NAV_TOP } from '@/lib/navigation/registry';
import { NARROW_MEDIA_QUERY } from '@/lib/layout/breakpoints';

import { clearBody, nextFrame, pressKey, settle } from '../testing/dom';
import { fakeSession } from '../testing/workspace';
import { ToastService } from '../ui/toast.service';
import { BrahmaConsoleDoor, HelpChatDoor, NewChatDoor } from './doors';
import { LeftSidebar } from './left-sidebar';
import { NarrowDrawer } from './narrow-drawer';
import { NavRailService } from './nav-rail.service';
import { ShellBridgeService } from './shell-bridge.service';
import { WorkspaceService } from './workspace.service';

describe('LeftSidebar (the rail, its flyout and the drawer)', () => {
  let fixture: ComponentFixture<LeftSidebar>;
  let element: HTMLElement;
  let workspace: WorkspaceService;
  let rail: NavRailService;
  let drawer: NarrowDrawer;
  let narrow: boolean;
  let narrowListeners: (() => void)[];
  let nativeMenu: ((itemId: string) => void) | null;

  async function render(providers: unknown[] = []) {
    narrowListeners = [];
    nativeMenu = null;
    vi.stubGlobal('matchMedia', (query: string) => ({
      get matches() {
        return query === NARROW_MEDIA_QUERY && narrow;
      },
      media: query,
      addEventListener: (_: string, listener: () => void) => narrowListeners.push(listener),
      removeEventListener: () => {},
    }));
    TestBed.configureTestingModule({
      providers: [
        fakeSession().provider,
        NarrowDrawer,
        NavRailService,
        {
          provide: ShellBridgeService,
          useValue: {
            onNavigate: (listener: (itemId: string) => void) => {
              nativeMenu = listener;
              return () => (nativeMenu = null);
            },
          },
        },
        ...(providers as never[]),
      ],
    });
    fixture = TestBed.createComponent(LeftSidebar);
    element = fixture.nativeElement as HTMLElement;
    document.body.appendChild(element);
    workspace = TestBed.inject(WorkspaceService);
    rail = TestBed.inject(NavRailService);
    drawer = TestBed.inject(NarrowDrawer);
    await flush();
  }

  async function flush() {
    await settle(fixture);
    await nextFrame();
    await settle(fixture);
  }

  const button = (id: string) => element.querySelector<HTMLElement>(`.qt-left-sidebar [data-nav="${id}"]`)!;
  const flyout = () => document.querySelector<HTMLElement>('.qt-left-sidebar-popout');
  const rows = () => [...(flyout()?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
  const frontKind = () => rail.currentTabKind();
  const click = async (target: HTMLElement) => {
    target.click();
    await flush();
  };

  beforeEach(() => {
    narrow = false;
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearBody();
    localStorage.clear();
  });

  it('draws the rail from the navigation registry, in its order, each button named', async () => {
    await render();
    const expected = [...NAV_TOP, ...NAV_GROUPS, ...NAV_PINNED, NAV_PROFILE].map((entry) => entry.id);
    const drawn = [...element.querySelectorAll<HTMLElement>('.qt-left-sidebar [data-nav]')].map((el) => el.dataset['nav']);
    expect(drawn).toEqual(expected);
    for (const group of NAV_GROUPS) {
      expect(button(group.id).getAttribute('aria-label')).toBe(group.label);
      expect(button(group.id).getAttribute('aria-haspopup')).toBe('menu');
      expect(button(group.id).getAttribute('aria-expanded')).toBe('false');
    }
    expect(element.querySelector('aside')!.getAttribute('aria-label')).toBe('Main navigation');
    expect(element.querySelector('nav')!.getAttribute('aria-label')).toBe('Quick navigation');
    expect(button(NAV_PROFILE.id).getAttribute('aria-label')).toBe('Profile menu');
  });

  it('opens a top-level destination as a tab on a plain click, and leaves a modified click to the browser', async () => {
    await render();
    const characters = button('characters');
    expect(characters.tagName).toBe('A');
    const modified = new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true });
    characters.addEventListener('click', (e) => e.preventDefault(), { once: true });
    characters.dispatchEvent(modified);
    expect(frontKind()).toBe('home');

    await click(characters);
    expect(frontKind()).toBe('aurora');
    expect(characters.getAttribute('aria-current')).toBe('page');
    expect(button('home').getAttribute('aria-current')).toBeNull();
  });

  it('opens a group\'s menu on click, with the registry\'s rows, and opens the tab a row names', async () => {
    await render();
    await click(button('conversations'));
    expect(button('conversations').getAttribute('aria-expanded')).toBe('true');
    const menu = flyout()!.querySelector('[role="menu"]')!;
    expect(menu.id).toBe(button('conversations').getAttribute('aria-controls'));
    expect(document.getElementById(menu.getAttribute('aria-labelledby')!)?.textContent).toBe('Conversations');
    expect(flyout()!.parentElement).toBe(document.body);
    expect(rows().map((row) => row.textContent?.trim())).toEqual(['Chats', 'New Chat…', 'Scenarios', 'Console']);

    await click(rows()[2]!);
    expect(frontKind()).toBe('scenarios');
    expect(flyout()).toBeNull();
    // The group holding the surface on show is marked.
    expect(button('conversations').getAttribute('aria-current')).toBe('page');
  });

  it('works from the keyboard: Right opens on the first row, arrows move, Escape closes and returns focus', async () => {
    await render();
    button('library').focus();
    pressKey('ArrowRight', button('library'));
    await flush();
    expect(document.activeElement).toBe(rows()[0]);
    pressKey('ArrowDown');
    expect(document.activeElement).toBe(rows()[1]);
    pressKey('End');
    expect(document.activeElement).toBe(rows().at(-1));
    pressKey('ArrowDown');
    expect(document.activeElement).toBe(rows()[0]);
    pressKey('ArrowUp');
    expect(document.activeElement).toBe(rows().at(-1));
    pressKey('Home');
    expect(document.activeElement).toBe(rows()[0]);

    pressKey('Escape');
    await flush();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(flyout()).toBeNull();
    expect(document.activeElement).toBe(button('library'));
  });

  it('closes on a press outside, on Left, and when its own button is clicked again', async () => {
    await render();
    await click(button('objects'));
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    await flush();
    expect(flyout()).toBeNull();

    await click(button('objects'));
    pressKey('ArrowLeft', rows()[0]!);
    await flush();
    expect(flyout()).toBeNull();

    await click(button('objects'));
    await click(button('objects'));
    expect(flyout()).toBeNull();
  });

  it('shows one flyout at a time', async () => {
    await render();
    await click(button('objects'));
    await click(button('studio'));
    expect(document.querySelectorAll('.qt-left-sidebar-popout')).toHaveLength(1);
    expect(rows().map((row) => row.textContent?.trim())).toEqual(['Generate Image', 'Theme Editor', 'Theme Gallery', 'Theme…']);
  });

  it('opens the profile menu and its rows', async () => {
    await render();
    await click(button('profile-menu'));
    expect(rows().map((row) => row.textContent?.trim())).toEqual(['Profile', 'About']);
    await click(rows()[1]!);
    expect(frontKind()).toBe('about');
  });

  it('says a panel is not ported while no lane has given it contents', async () => {
    await render();
    await click(button('quick-hide'));
    expect(button('quick-hide').getAttribute('aria-expanded')).toBe('true');
    expect(flyout()!.getAttribute('role')).toBe('dialog');
    expect(flyout()!.textContent).toContain('The Quick-hide panel has not been ported to the Angular app yet.');

    await click(button('studio'));
    await click(rows().at(-1)!);
    expect(flyout()!.textContent).toContain('has not been ported to the Angular app yet.');
  });

  it('opens the lanes\' doors when they are provided, and says so when they are not', async () => {
    const newChat = { open: vi.fn() };
    const helpChat = {
      isEligible: signal(true),
      eligibilityLoading: signal(false),
      openHelpChat: vi.fn(),
      reportWorkspacePageUrl: vi.fn(),
    };
    await render([
      { provide: NewChatDoor, useValue: newChat },
      { provide: HelpChatDoor, useValue: helpChat },
    ]);
    await click(button('conversations'));
    await click(rows()[1]!);
    expect(newChat.open).toHaveBeenCalledTimes(1);
    await click(button('help'));
    expect(helpChat.openHelpChat).toHaveBeenCalledTimes(1);

    vi.unstubAllGlobals();
    clearBody();
    await render();
    const info = vi.spyOn(TestBed.inject(ToastService), 'info');
    await click(button('help'));
    expect(info).toHaveBeenCalledWith('The help chat has not been ported to the Angular app yet.');
    await click(button('library'));
    await click(rows()[4]!);
    expect(info).toHaveBeenLastCalledWith('The document picker has not been ported to the Angular app yet.');
  });

  it('greys out the Console row, with its reason, while no connection allows tools', async () => {
    await render([{ provide: BrahmaConsoleDoor, useValue: { isEligible: signal(false) } }]);
    await click(button('conversations'));
    const consoleRow = rows()[3]!;
    expect(consoleRow.getAttribute('aria-disabled')).toBe('true');
    const reason = document.getElementById(consoleRow.getAttribute('aria-describedby')!);
    expect(reason?.textContent?.trim()).toBe('Needs a connection profile that allows tools');
    await click(consoleRow);
    expect(frontKind()).toBe('home');
  });

  it('runs the same activator for the desktop shell\'s native menu', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await render();
    nativeMenu!('files');
    expect(frontKind()).toBe('files');
    nativeMenu!('no-such-item');
    expect(warn).toHaveBeenCalled();
    expect(frontKind()).toBe('files');
    warn.mockRestore();
  });

  it('is a drawer on a narrow viewport: inert until opened, focus held, closed by Escape, the scrim and a choice', async () => {
    narrow = true;
    await render();
    const aside = element.querySelector<HTMLElement>('aside')!;
    expect(aside.dataset['drawer']).toBe('closed');
    expect(aside.hasAttribute('inert')).toBe(true);
    expect(element.querySelector('.qt-narrow-drawer-scrim')).toBeNull();

    drawer.toggle();
    await flush();
    expect(aside.dataset['drawer']).toBe('open');
    expect(aside.hasAttribute('inert')).toBe(false);
    expect(aside.contains(document.activeElement)).toBe(true);

    pressKey('Escape', aside);
    await flush();
    expect(drawer.open()).toBe(false);

    drawer.toggle();
    await flush();
    await click(element.querySelector<HTMLElement>('.qt-narrow-drawer-scrim')!);
    expect(drawer.open()).toBe(false);

    drawer.toggle();
    await flush();
    await click(button('characters'));
    expect(frontKind()).toBe('aurora');
    expect(drawer.open()).toBe(false);
  });

  it('keeps the drawer open under a group\'s sheet, and closes both on a choice', async () => {
    narrow = true;
    await render();
    drawer.toggle();
    await flush();
    await click(button('library'));
    expect(drawer.open()).toBe(true);
    expect(flyout()).not.toBeNull();
    await click(rows()[1]!);
    expect(frontKind()).toBe('files');
    expect(flyout()).toBeNull();
    expect(drawer.open()).toBe(false);
  });
});
