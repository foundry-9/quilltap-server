import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';

import type { DialogOrigin } from '@/lib/ui/dialog-routing';
import type { PaneId, WorkspaceState, WorkspaceTab } from '@/lib/workspace/types';

import { byText, clearBody, mount, nextFrame, pressKey, pressMouse, settle } from '../testing/dom';
import {
  DIALOG_TARGET,
  DialogLayerService,
  DialogOriginScope,
  DialogPane,
  DialogPaneForTab,
  PaneDialogHost,
  WORKSPACE_TAB_VISIBLE,
  WindowDialogScope,
  dialogLayoutOf,
  injectCaptureDialogOrigin,
  injectDialogPlacement,
  windowContainer,
} from './dialog-layer';
import { Modal } from './modal';

/** A workspace state with the given tab ids in each pane; `right: null` is unsplit. */
function stateOf(
  left: string[],
  leftActive: string | null,
  right: string[] | null = null,
  rightActive: string | null = null,
  focusedPane: PaneId = 'left',
): WorkspaceState {
  const tabs: Record<string, WorkspaceTab> = {};
  for (const id of [...left, ...(right ?? [])]) tabs[id] = { id, kind: 'home', title: id };
  return {
    tabs,
    panes: {
      left: { order: left, activeTabId: leftActive },
      right: right ? { order: right, activeTabId: rightActive } : null,
    },
    focusedPane,
    splitRatio: 0.5,
  };
}

/** Home alone, unsplit. */
const SINGLE = () => stateOf(['home'], 'home');
/** Home on the left, Aurora on the right. */
const SPLIT = (focused: PaneId = 'left') => stateOf(['home'], 'home', ['aurora'], 'aurora', focused);

/** Reads the one answer a shell reads, without drawing a dialog. */
@Component({
  selector: 'qt-test-placement-probe',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: '',
})
class PlacementProbe {
  readonly open = input(false);
  readonly placement = injectDialogPlacement(() => this.open());
}

/** A tab's view: buttons that open a dialog, and a child dialog, from inside it. */
@Component({
  selector: 'qt-test-tab-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, WindowDialogScope],
  template: `
    <button type="button" [attr.data-testid]="'open-' + tabId()" (click)="modal.set(true)">open-{{ tabId() }}</button>
    <button type="button" [attr.data-testid]="'console-' + tabId()" (click)="consoleDialog.set(true)">console</button>
    <qt-modal [open]="modal()" [title]="'Dialog ' + tabId()" (closed)="modal.set(false)">
      <button type="button" [attr.data-testid]="'child-' + tabId()" (click)="child.set(true)">child-{{ tabId() }}</button>
      <qt-modal [open]="child()" [title]="'Child ' + tabId()" (closed)="child.set(false)"><p>child body</p></qt-modal>
    </qt-modal>
    <div qtWindowDialogScope>
      <qt-modal [open]="consoleDialog()" [title]="'Console dialog ' + tabId()" (closed)="consoleDialog.set(false)">
        <p>from the console</p>
      </qt-modal>
    </div>
  `,
})
class TabView {
  readonly tabId = input.required<string>();
  readonly modal = signal(false);
  readonly child = signal(false);
  readonly consoleDialog = signal(false);
}

/**
 * The workspace as the dialog layer sees it: a rail (with the dialogs that
 * have no tab), a tab strip and a kept-alive view per tab, and one dialog
 * host per drawn pane. It hands its layout to the layer as the real workspace
 * will.
 */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, PaneDialogHost, DialogPane, DialogOriginScope, DialogPaneForTab, TabView, PlacementProbe],
  template: `
    <div data-testid="rail">
      <button type="button" data-testid="rail-button">Rail</button>
      <input aria-label="rail field" data-testid="rail-field" />
      <qt-modal [open]="loose()" title="Loose dialog" (closed)="loose.set(false)"><p>no tab</p></qt-modal>
      <div [qtDialogOrigin]="origin()">
        <qt-modal [open]="newChat()" title="Start a chat" (closed)="newChat.set(false)"><p>new chat form</p></qt-modal>
      </div>
      <div [qtDialogPaneForTab]="documentTab()">
        <qt-modal [open]="documentDialog()" title="Document dialog" (closed)="documentDialog.set(false)">
          <p>from the document pane</p>
        </qt-modal>
      </div>
      <qt-test-placement-probe #railProbe [open]="probeOpen()" />
    </div>

    <div role="tablist" data-qt-workspace-pane="left" data-testid="strip-left"></div>
    @if (state().panes.right) {
      <div role="tablist" data-qt-workspace-pane="right" data-testid="strip-right"></div>
    }

    @for (id of tabIds(); track id) {
      @if (layout().paneOfTab(id); as pane) {
        <div
          [attr.data-testid]="'view-' + id"
          [attr.data-qt-workspace-pane]="pane"
          [qtDialogPane]="pane"
          [qtDialogPaneShown]="layout().tabShown(id)"
          [style.display]="layout().tabShown(id) ? null : 'none'"
        >
          <qt-test-tab-view [tabId]="id" />
        </div>
      }
    }

    @if (hostsMounted()) {
      <qt-pane-dialog-host
        [pane]="'left'"
        [column]="1"
        [drawn]="layout().paneShown('left')"
        [focused]="layout().focusedPane === 'left'"
        (press)="presses.push($event)"
      />
      @if (state().panes.right) {
        <qt-pane-dialog-host
          [pane]="'right'"
          [column]="3"
          [drawn]="layout().paneShown('right')"
          [focused]="layout().focusedPane === 'right'"
          (press)="presses.push($event)"
        />
      }
    }
  `,
})
class Workspace {
  /** What the next mounted workspace starts with. */
  static initial: { state: WorkspaceState; hostsMounted: boolean; loose: boolean } = {
    state: SINGLE(),
    hostsMounted: true,
    loose: false,
  };

  readonly state = signal(Workspace.initial.state);
  readonly narrow = signal(false);
  readonly hostsMounted = signal(Workspace.initial.hostsMounted);
  readonly loose = signal(Workspace.initial.loose);
  readonly newChat = signal(false);
  readonly origin = signal<DialogOrigin | null>(null);
  readonly documentTab = signal<string | null>(null);
  readonly documentDialog = signal(false);
  readonly probeOpen = signal(false);
  readonly presses: PaneId[] = [];

  readonly layout = computed(() => dialogLayoutOf(this.state(), this.narrow()));
  readonly tabIds = computed(() => Object.keys(this.state().tabs));
  readonly railProbe = viewChild.required<PlacementProbe>('railProbe');
  readonly captureOrigin = injectCaptureDialogOrigin();

  constructor() {
    const layer = inject(DialogLayerService);
    effect(() => layer.setLayout(this.layout()));
    inject(DestroyRef).onDestroy(() => layer.setLayout(null));
  }

  /** As the New Chat provider opens: read where it was asked, then show it. */
  openNewChat(tabId?: string | null): void {
    this.origin.set(this.captureOrigin(tabId));
    this.newChat.set(true);
  }
}

/** A page with no workspace: setup, unlock. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, PlacementProbe],
  template: `
    <div data-testid="page">
      <qt-modal title="Setup dialog"><p>body</p></qt-modal>
      <qt-test-placement-probe #probe [open]="true" />
    </div>
  `,
})
class Page {
  readonly probe = viewChild.required<PlacementProbe>('probe');
  readonly captureOrigin = injectCaptureDialogOrigin();
}

const tabVisible = signal(true);

/** A dialog on the window inside a kept-alive tab that says whether it is on screen. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal],
  providers: [{ provide: WORKSPACE_TAB_VISIBLE, useValue: tabVisible.asReadonly() }],
  template: `<qt-modal title="Tab dialog"><p>body</p></qt-modal>`,
})
class InTab {}

const target: { container: HTMLElement | null } = { container: null };

/** A dialog mounted imperatively, told where to render. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PlacementProbe, PaneDialogHost],
  providers: [{ provide: DIALOG_TARGET, useValue: target }],
  template: `
    <qt-pane-dialog-host [pane]="'left'" [column]="1" [focused]="true" />
    <div #told data-testid="told"></div>
    <qt-test-placement-probe #probe [open]="open()" />
  `,
})
class Told {
  readonly open = signal(true);
  readonly probe = viewChild.required<PlacementProbe>('probe');
  readonly told = viewChild.required<ElementRef<HTMLElement>>('told');
}

const at = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!;

function host(pane: PaneId): HTMLElement {
  const element = document.querySelector<HTMLElement>(`[data-qt-dialog-host][data-qt-workspace-pane="${pane}"]`);
  if (!element) throw new Error(`no ${pane} dialog host`);
  return element;
}

/** The drawn dialog with this accessible name, or null. */
function dialogNamed(name: string): HTMLElement | null {
  return (
    [...document.querySelectorAll<HTMLElement>('[data-qt-modal]')].find(
      (dialog) => document.getElementById(dialog.getAttribute('aria-labelledby') ?? '')?.textContent === name,
    ) ?? null
  );
}

function overlayOf(dialog: HTMLElement | null): HTMLElement {
  return dialog!.closest('.qt-dialog-overlay') as HTMLElement;
}

/** Which panes report a drawn dialog; a pane never reported counts as clear. */
function panesOpen(layer: DialogLayerService): { left: boolean; right: boolean } {
  const open = layer.paneDialogsOpen();
  return { left: Boolean(open.left), right: Boolean(open.right) };
}

function focusNowhere(): void {
  (document.activeElement as HTMLElement | null)?.blur();
}

describe('the pane dialog layer (#645)', () => {
  let layer: DialogLayerService;

  async function render(
    initial: Partial<(typeof Workspace)['initial']> = {},
  ): Promise<{ fixture: ComponentFixture<Workspace>; ws: Workspace }> {
    Workspace.initial = { state: SINGLE(), hostsMounted: true, loose: false, ...initial };
    const { fixture } = mount(Workspace);
    await settle(fixture);
    layer = TestBed.inject(DialogLayerService);
    return { fixture, ws: fixture.componentInstance };
  }

  const renderSplit = (focused: PaneId = 'left') => render({ state: SPLIT(focused) });

  /** Click a button and let the dialog it opens be drawn, placed and focused. */
  async function click(fixture: ComponentFixture<unknown>, testId: string): Promise<void> {
    at(testId).click();
    await settle(fixture);
    await nextFrame();
  }

  afterEach(() => {
    clearBody();
    tabVisible.set(true);
    target.container = null;
  });

  describe('the hosts', () => {
    it('draws one dialog host per pane, over the content row, under the tab strip', async () => {
      await renderSplit();
      expect(host('left').style.gridRow).toBe('2');
      expect(host('right').style.gridRow).toBe('2');
      expect(host('left').style.gridColumn).toBe('1');
      expect(host('right').style.gridColumn).toBe('3');
      expect(host('right').classList.contains('qt-pane-dialog-host')).toBe(true);
      expect(host('right').tagName).toBe('QT-PANE-DIALOG-HOST');
      expect(host('left').getAttribute('data-qt-dialog-host')).toBe('');
      expect(host('left').children).toHaveLength(0);
      expect(document.querySelectorAll('[data-qt-dialog-host]')).toHaveLength(2);
    });

    it('marks the focused pane\'s host, and only it', async () => {
      const { fixture, ws } = await renderSplit('right');
      expect(host('right').getAttribute('data-focused')).toBe('');
      expect(host('left').hasAttribute('data-focused')).toBe(false);
      ws.state.set(SPLIT('left'));
      await settle(fixture);
      expect(host('left').getAttribute('data-focused')).toBe('');
      expect(host('right').hasAttribute('data-focused')).toBe(false);
    });

    it('is not drawn while its pane is not: narrow, the other pane', async () => {
      const { fixture, ws } = await renderSplit('right');
      expect(host('left').style.display).toBe('');
      expect(host('right').style.display).toBe('');
      ws.narrow.set(true);
      await settle(fixture);
      expect(host('left').style.display).toBe('none');
      expect(host('right').style.display).toBe('');
    });

    it('registers itself with the layer, and leaves it when it goes', async () => {
      const { fixture, ws } = await renderSplit();
      expect(layer.layer()?.hosts.left).toBe(host('left'));
      expect(layer.layer()?.hosts.right).toBe(host('right'));

      ws.state.set(SINGLE());
      await settle(fixture);
      expect(layer.layer()?.hosts.left).toBe(host('left'));
      expect(layer.layer()?.hosts.right).toBeUndefined();

      ws.hostsMounted.set(false);
      await settle(fixture);
      expect(layer.layer()).toBeNull();
    });

    it('there is no layer without a workspace layout, even with a host', async () => {
      await render();
      expect(layer.layer()).not.toBeNull();
      layer.setLayout(null);
      expect(layer.layer()).toBeNull();
    });

    it('there is no layer once the workspace is destroyed', async () => {
      const { fixture } = await renderSplit();
      fixture.destroy();
      expect(layer.layer()).toBeNull();
      expect(panesOpen(layer)).toEqual({ left: false, right: false });
    });

    it('registering the same element twice, or removing an absent one, changes nothing', async () => {
      await render();
      const before = layer.layer();
      layer.registerHost('left', host('left'));
      layer.registerHost('right', null);
      expect(layer.layer()).toBe(before);
    });

    it('a press inside one of its dialogs gives the pane focus; a press elsewhere does not', async () => {
      const { fixture, ws } = await renderSplit();
      await click(fixture, 'open-aurora');
      pressMouse(dialogNamed('Dialog aurora')!);
      expect(ws.presses).toEqual(['right']);
      pressMouse(at('view-aurora'));
      pressMouse(at('rail'));
      expect(ws.presses).toEqual(['right']);
      // The backdrop is in the host too.
      await click(fixture, 'open-home');
      pressMouse(overlayOf(dialogNamed('Dialog home')));
      expect(ws.presses).toEqual(['right', 'left']);
    });

    it('reports which panes have a dialog drawn over them', async () => {
      const { fixture } = await renderSplit();
      expect(panesOpen(layer)).toEqual({ left: false, right: false });

      await click(fixture, 'open-aurora');
      await vi.waitFor(() => expect(panesOpen(layer)).toEqual({ left: false, right: true }));

      await click(fixture, 'open-home');
      await vi.waitFor(() => expect(panesOpen(layer)).toEqual({ left: true, right: true }));

      const dialog = dialogNamed('Dialog aurora')!;
      dialog.focus();
      pressKey('Escape', dialog);
      await settle(fixture);
      await vi.waitFor(() => expect(panesOpen(layer)).toEqual({ left: true, right: false }));
    });

    it('counts an open slide-over in the host, by its data-open', async () => {
      await render();
      const panel = document.createElement('div');
      panel.className = 'qt-slide-over-panel';
      panel.setAttribute('data-open', 'false');
      host('left').appendChild(panel);
      await vi.waitFor(() => expect(panesOpen(layer).left).toBe(false));
      panel.setAttribute('data-open', 'true');
      await vi.waitFor(() => expect(panesOpen(layer).left).toBe(true));
      panel.setAttribute('data-open', 'false');
      await vi.waitFor(() => expect(panesOpen(layer).left).toBe(false));
    });

    it('a host that goes reports its pane clear', async () => {
      const { fixture, ws } = await renderSplit();
      await click(fixture, 'open-aurora');
      await vi.waitFor(() => expect(panesOpen(layer).right).toBe(true));
      ws.state.set(SINGLE());
      await settle(fixture);
      expect(panesOpen(layer).right).toBe(false);
    });
  });

  describe('the layout a workspace state amounts to', () => {
    it('unsplit: one pane, shown; the right one is not', () => {
      const layout = dialogLayoutOf(stateOf(['home', 'aurora'], 'aurora'), false);
      expect(layout.focusedPane).toBe('left');
      expect(layout.paneOfTab('home')).toBe('left');
      expect(layout.paneOfTab('aurora')).toBe('left');
      expect(layout.paneOfTab('gone')).toBeNull();
      expect(layout.paneShown('left')).toBe(true);
      expect(layout.paneShown('right')).toBe(false);
      expect(layout.tabShown('aurora')).toBe(true);
      expect(layout.tabShown('home')).toBe(false);
      expect(layout.tabShown('gone')).toBe(false);
    });

    it('split: both panes shown, each with its front tab', () => {
      const layout = dialogLayoutOf(stateOf(['home', 'files'], 'files', ['aurora'], 'aurora', 'right'), false);
      expect(layout.focusedPane).toBe('right');
      expect(layout.paneOfTab('aurora')).toBe('right');
      expect(layout.paneShown('left')).toBe(true);
      expect(layout.paneShown('right')).toBe(true);
      expect(layout.tabShown('files')).toBe(true);
      expect(layout.tabShown('home')).toBe(false);
      expect(layout.tabShown('aurora')).toBe(true);
    });

    it('narrow and split: only the focused pane, and its front tab, are shown', () => {
      const layout = dialogLayoutOf(SPLIT('right'), true);
      expect(layout.paneShown('left')).toBe(false);
      expect(layout.paneShown('right')).toBe(true);
      expect(layout.tabShown('home')).toBe(false);
      expect(layout.tabShown('aurora')).toBe(true);
    });

    it('narrow and unsplit: the one pane is shown', () => {
      const layout = dialogLayoutOf(SINGLE(), true);
      expect(layout.paneShown('left')).toBe(true);
      expect(layout.tabShown('home')).toBe(true);
    });

    it('a focused right pane that is gone counts as the left', () => {
      const layout = dialogLayoutOf(stateOf(['home'], 'home', null, null, 'right'), false);
      expect(layout.focusedPane).toBe('left');
      expect(layout.paneShown('right')).toBe(false);
    });
  });

  describe('a dialog in a tab', () => {
    it('is placed in that pane\'s host, not on the window', async () => {
      const { fixture } = await renderSplit();
      await click(fixture, 'open-home');
      const left = dialogNamed('Dialog home')!;
      expect(left.getAttribute('role')).toBe('dialog');
      expect(host('left').contains(left)).toBe(true);
      expect(overlayOf(left).parentElement).toBe(host('left'));
      expect(overlayOf(left).hasAttribute('data-qt-window-layer')).toBe(false);

      await click(fixture, 'open-aurora');
      const right = dialogNamed('Dialog aurora')!;
      expect(host('right').contains(right)).toBe(true);
      expect(host('left').contains(right)).toBe(false);
    });

    it('a nested dialog stays in its parent\'s pane, above it', async () => {
      const { fixture } = await renderSplit();
      await click(fixture, 'open-aurora');
      await click(fixture, 'child-aurora');
      const child = dialogNamed('Child aurora')!;
      const parent = dialogNamed('Dialog aurora')!;
      expect(host('right').contains(child)).toBe(true);
      expect(overlayOf(parent).compareDocumentPosition(overlayOf(child)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('Escape goes to the topmost dialog of the pane holding focus', async () => {
      const { fixture } = await renderSplit();
      await click(fixture, 'open-home');
      await click(fixture, 'open-aurora');
      const left = dialogNamed('Dialog home')!;
      const right = dialogNamed('Dialog aurora')!;

      // Focus in the left pane's dialog: only it closes, though the right
      // pane's dialog was opened later.
      left.focus();
      pressKey('Escape', left);
      await settle(fixture);
      expect(dialogNamed('Dialog home')).toBeNull();
      expect(dialogNamed('Dialog aurora')).toBe(right);

      right.focus();
      pressKey('Escape', right);
      await settle(fixture);
      expect(dialogNamed('Dialog aurora')).toBeNull();
    });

    it('Escape with focus in the pane\'s own view or tab strip reaches its dialog', async () => {
      const { fixture } = await renderSplit();
      await click(fixture, 'open-home');
      await click(fixture, 'open-aurora');
      at('open-aurora').focus();
      pressKey('Escape');
      await settle(fixture);
      expect(dialogNamed('Dialog aurora')).toBeNull();
      expect(dialogNamed('Dialog home')).not.toBeNull();
    });

    it('Escape with focus outside every pane closes no pane\'s dialog', async () => {
      const { fixture } = await renderSplit();
      await click(fixture, 'open-home');
      await click(fixture, 'open-aurora');

      focusNowhere();
      pressKey('Escape', document.body);
      at('rail-field').focus();
      pressKey('Escape', at('rail-field'));
      await settle(fixture);

      expect(dialogNamed('Dialog home')).not.toBeNull();
      expect(dialogNamed('Dialog aurora')).not.toBeNull();
    });

    it('a press in the other pane, a tab strip or the rail closes nothing; its own backdrop does', async () => {
      const { fixture } = await renderSplit();
      await click(fixture, 'open-home');
      const left = dialogNamed('Dialog home')!;

      pressMouse(at('view-aurora'));
      pressMouse(at('strip-right'));
      pressMouse(at('strip-left'));
      pressMouse(at('rail'));
      await settle(fixture);
      expect(dialogNamed('Dialog home')).toBe(left);

      pressMouse(overlayOf(left));
      await settle(fixture);
      expect(dialogNamed('Dialog home')).toBeNull();
    });

    it('a press on one pane\'s backdrop leaves the other pane\'s dialog open', async () => {
      const { fixture } = await renderSplit();
      await click(fixture, 'open-home');
      await click(fixture, 'open-aurora');
      pressMouse(overlayOf(dialogNamed('Dialog aurora')));
      await settle(fixture);
      expect(dialogNamed('Dialog aurora')).toBeNull();
      expect(dialogNamed('Dialog home')).not.toBeNull();
    });

    it('stands down while its tab is hidden and comes back with it', async () => {
      const { fixture, ws } = await render();
      await click(fixture, 'open-home');
      expect(dialogNamed('Dialog home')).not.toBeNull();

      ws.state.set(stateOf(['home', 'aurora'], 'aurora'));
      await settle(fixture);
      expect(dialogNamed('Dialog home')).toBeNull();
      expect(document.querySelector('.qt-dialog-overlay')).toBeNull();
      // Standing down, it answers nothing: the caller's state is untouched.
      at('open-aurora').focus();
      pressKey('Escape');

      ws.state.set(stateOf(['home', 'aurora'], 'home'));
      await settle(fixture);
      expect(dialogNamed('Dialog home')).not.toBeNull();
      expect(host('left').contains(dialogNamed('Dialog home'))).toBe(true);
    });

    it('follows its tab to the other pane', async () => {
      const { fixture, ws } = await render({ state: stateOf(['home', 'aurora'], 'aurora') });
      await click(fixture, 'open-aurora');
      const dialog = dialogNamed('Dialog aurora')!;
      expect(host('left').contains(dialog)).toBe(true);

      ws.state.set(SPLIT());
      await settle(fixture);
      expect(dialogNamed('Dialog aurora')).toBe(dialog);
      expect(overlayOf(dialog).parentElement).toBe(host('right'));
    });

    it('narrow and split, stands down with its pane and returns when the pane has focus', async () => {
      const { fixture, ws } = await renderSplit('left');
      await click(fixture, 'open-aurora');
      expect(dialogNamed('Dialog aurora')).not.toBeNull();

      ws.narrow.set(true);
      await settle(fixture);
      expect(dialogNamed('Dialog aurora')).toBeNull();

      ws.state.set(SPLIT('right'));
      await settle(fixture);
      expect(host('right').contains(dialogNamed('Dialog aurora'))).toBe(true);
    });
  });

  describe('window-level providers', () => {
    it('New Chat opened from a tab covers that tab\'s pane', async () => {
      const { fixture, ws } = await renderSplit('left');
      ws.openNewChat('aurora');
      await settle(fixture);
      expect(ws.origin()).toEqual({ tabId: 'aurora', pane: 'right' });
      expect(host('right').contains(dialogNamed('Start a chat'))).toBe(true);
    });

    it('New Chat opened outside every tab covers the focused pane', async () => {
      const { fixture, ws } = await renderSplit('right');
      focusNowhere();
      ws.openNewChat();
      await settle(fixture);
      expect(ws.origin()).toEqual({ tabId: null, pane: 'right' });
      expect(host('right').contains(dialogNamed('Start a chat'))).toBe(true);
    });

    it('New Chat opened outside every tab with focus in a pane covers that pane', async () => {
      const { fixture, ws } = await renderSplit('right');
      at('open-home').focus();
      ws.openNewChat();
      await settle(fixture);
      expect(ws.origin()).toEqual({ tabId: null, pane: 'left' });
      expect(host('left').contains(dialogNamed('Start a chat'))).toBe(true);
    });

    it('asked for a tab that is gone, the origin names the focused pane', async () => {
      const { ws } = await renderSplit('right');
      expect(ws.captureOrigin('gone')).toEqual({ tabId: 'gone', pane: 'right' });
    });

    it('a dialog bound to a tab stands down with the tab and follows it', async () => {
      const { fixture, ws } = await render({ state: stateOf(['home', 'aurora'], 'aurora') });
      ws.openNewChat('aurora');
      await settle(fixture);
      expect(host('left').contains(dialogNamed('Start a chat'))).toBe(true);

      ws.state.set(stateOf(['home', 'aurora'], 'home'));
      await settle(fixture);
      expect(dialogNamed('Start a chat')).toBeNull();

      ws.state.set(SPLIT());
      await settle(fixture);
      expect(host('right').contains(dialogNamed('Start a chat'))).toBe(true);
    });

    it('when its tab is gone the pane decides, and when the pane is gone the focused one does', async () => {
      const { fixture, ws } = await renderSplit('left');
      ws.openNewChat('aurora');
      await settle(fixture);
      expect(host('right').contains(dialogNamed('Start a chat'))).toBe(true);

      // The tab closes, the pane stays with another tab in it.
      ws.state.set(stateOf(['home'], 'home', ['files'], 'files'));
      await settle(fixture);
      expect(host('right').contains(dialogNamed('Start a chat'))).toBe(true);

      // The split closes.
      ws.state.set(SINGLE());
      await settle(fixture);
      expect(host('left').contains(dialogNamed('Start a chat'))).toBe(true);
    });

    it('with no origin the dialog is placed as one with no tab is', async () => {
      const { fixture, ws } = await renderSplit('right');
      focusNowhere();
      ws.newChat.set(true);
      await settle(fixture);
      expect(ws.origin()).toBeNull();
      expect(host('right').contains(dialogNamed('Start a chat'))).toBe(true);
    });
  });

  describe('a pane drawn inside another tab', () => {
    it('its dialogs follow that tab: its pane, and whether it is on screen', async () => {
      const { fixture, ws } = await renderSplit('left');
      ws.documentTab.set('aurora');
      ws.documentDialog.set(true);
      await settle(fixture);
      expect(host('right').contains(dialogNamed('Document dialog'))).toBe(true);

      ws.state.set(stateOf(['home'], 'home', ['aurora', 'files'], 'files'));
      await settle(fixture);
      expect(dialogNamed('Document dialog')).toBeNull();

      ws.state.set(stateOf(['home', 'aurora'], 'aurora'));
      await settle(fixture);
      expect(host('left').contains(dialogNamed('Document dialog'))).toBe(true);
    });

    it('with no tab, or a tab that is gone, the dialog is placed as one with no tab is', async () => {
      const { fixture, ws } = await renderSplit('right');
      focusNowhere();
      ws.documentDialog.set(true);
      await settle(fixture);
      expect(host('right').contains(dialogNamed('Document dialog'))).toBe(true);

      ws.documentTab.set('gone');
      await settle(fixture);
      expect(host('right').contains(dialogNamed('Document dialog'))).toBe(true);
    });
  });

  describe('dialogs with no tab', () => {
    it('lands in the host of the pane holding focus, not on the window', async () => {
      const { fixture, ws } = await renderSplit('left');
      at('open-aurora').focus();
      ws.loose.set(true);
      await settle(fixture);
      const dialog = dialogNamed('Loose dialog')!;
      expect(host('right').contains(dialog)).toBe(true);
      expect(overlayOf(dialog).parentElement).not.toBe(document.body);
    });

    it('with focus outside every pane, lands in the focused pane', async () => {
      const { fixture, ws } = await renderSplit('right');
      at('rail-button').focus();
      ws.loose.set(true);
      await settle(fixture);
      expect(host('right').contains(dialogNamed('Loose dialog'))).toBe(true);
    });

    it('opened before the hosts register, is placed in the focused pane once they do', async () => {
      const { fixture, ws } = await render({ hostsMounted: false, loose: true });
      const dialog = dialogNamed('Loose dialog')!;
      expect(overlayOf(dialog).parentElement).toBe(document.body);
      expect(document.querySelector('[data-qt-dialog-host]')).toBeNull();

      ws.hostsMounted.set(true);
      await settle(fixture);
      expect(host('left').contains(dialogNamed('Loose dialog'))).toBe(true);
      expect(overlayOf(dialogNamed('Loose dialog')).hasAttribute('data-qt-window-layer')).toBe(false);
    });

    it('is bound to its pane: switching the pane\'s tab leaves it showing', async () => {
      const { fixture, ws } = await render();
      at('open-home').focus();
      ws.loose.set(true);
      await settle(fixture);
      await nextFrame();
      expect(host('left').contains(dialogNamed('Loose dialog'))).toBe(true);

      ws.state.set(stateOf(['home', 'aurora'], 'aurora'));
      await settle(fixture);
      expect(dialogNamed('Loose dialog')).not.toBeNull();

      // Closed and opened again from the other tab, it shows again.
      const dialog = dialogNamed('Loose dialog')!;
      dialog.focus();
      pressKey('Escape', dialog);
      await settle(fixture);
      expect(dialogNamed('Loose dialog')).toBeNull();
      at('open-aurora').focus();
      ws.loose.set(true);
      await settle(fixture);
      expect(host('left').contains(dialogNamed('Loose dialog'))).toBe(true);
    });

    it('keeps the pane it was opened from while open, wherever focus goes', async () => {
      const { fixture, ws } = await renderSplit('left');
      at('open-aurora').focus();
      ws.loose.set(true);
      await settle(fixture);
      expect(host('right').contains(dialogNamed('Loose dialog'))).toBe(true);

      at('open-home').focus();
      ws.state.set(SPLIT('left'));
      await settle(fixture);
      expect(host('right').contains(dialogNamed('Loose dialog'))).toBe(true);
    });

    it('moves to the focused pane, still showing, when its pane closes', async () => {
      const { fixture, ws } = await renderSplit('left');
      at('open-aurora').focus();
      ws.loose.set(true);
      await settle(fixture);
      const dialog = dialogNamed('Loose dialog')!;
      expect(host('right').contains(dialog)).toBe(true);

      ws.state.set(SINGLE());
      await settle(fixture);
      expect(document.querySelector('[data-qt-workspace-pane="right"][data-qt-dialog-host]')).toBeNull();
      expect(dialogNamed('Loose dialog')).toBe(dialog);
      expect(host('left').contains(dialog)).toBe(true);
    });

    it('narrow and split, shows while its pane does', async () => {
      const { fixture, ws } = await renderSplit('left');
      at('open-aurora').focus();
      ws.loose.set(true);
      ws.narrow.set(true);
      await settle(fixture);
      expect(dialogNamed('Loose dialog')).toBeNull();
      ws.state.set(SPLIT('right'));
      await settle(fixture);
      expect(host('right').contains(dialogNamed('Loose dialog'))).toBe(true);
    });
  });

  describe('the one answer the shells read', () => {
    it('before its first opening, a surface waits in the left pane, not shown', async () => {
      const { ws } = await renderSplit('right');
      expect(ws.railProbe().placement()).toEqual({ shown: false, container: host('left') });
    });

    it('open, it is in the pane it was asked from; closed, it stays parked there', async () => {
      const { fixture, ws } = await renderSplit('left');
      at('open-aurora').focus();
      ws.probeOpen.set(true);
      await settle(fixture);
      expect(ws.railProbe().placement()).toEqual({ shown: true, container: host('right') });

      at('open-home').focus();
      ws.probeOpen.set(false);
      await settle(fixture);
      expect(ws.railProbe().placement()).toEqual({ shown: false, container: host('right') });

      // The next opening reads the pane again.
      ws.probeOpen.set(true);
      await settle(fixture);
      expect(ws.railProbe().placement()).toEqual({ shown: true, container: host('left') });
    });

    it('an imperatively mounted dialog renders where it was told, or on the window', async () => {
      const { fixture } = mount(Told);
      await settle(fixture);
      const told = fixture.componentInstance;
      // Told nothing, it is on the window, though a pane host is there.
      expect(told.probe().placement()).toEqual({ shown: true, container: document.body });

      target.container = told.told().nativeElement;
      told.open.set(false);
      await settle(fixture);
      expect(told.probe().placement()).toEqual({ shown: false, container: at('told') });
      told.open.set(true);
      await settle(fixture);
      expect(told.probe().placement()).toEqual({ shown: true, container: at('told') });
    });

    it('the window\'s own container is the body', () => {
      expect(windowContainer()).toBe(document.body);
    });
  });

  describe('the window', () => {
    it('with no workspace host a dialog is placed on the window', async () => {
      const { fixture, element } = mount(Page);
      await settle(fixture);
      const dialog = dialogNamed('Setup dialog')!;
      expect(element.contains(dialog)).toBe(false);
      expect(overlayOf(dialog).parentElement).toBe(document.body);
      expect(overlayOf(dialog).hasAttribute('data-qt-window-layer')).toBe(true);
      expect(document.querySelector('[data-qt-dialog-host]')).toBeNull();
      expect(TestBed.inject(DialogLayerService).layer()).toBeNull();
      expect(fixture.componentInstance.probe().placement()).toEqual({ shown: true, container: document.body });
      // With no layer there is no origin to read.
      expect(fixture.componentInstance.captureOrigin()).toBeNull();
      expect(fixture.componentInstance.captureOrigin('home')).toBeNull();
    });

    it('a dialog opened while a window-wide surface is up opens on the window, and stays there', async () => {
      const { fixture } = await renderSplit();
      const viewer = document.createElement('div');
      viewer.setAttribute('data-qt-window-layer', '');
      document.body.appendChild(viewer);

      await click(fixture, 'open-aurora');
      const over = dialogNamed('Dialog aurora')!;
      expect(overlayOf(over).parentElement).toBe(document.body);
      expect(host('right').contains(over)).toBe(false);

      // The viewer closes under it: the dialog does not jump into the pane.
      viewer.remove();
      at('open-home').focus();
      await settle(fixture);
      expect(overlayOf(dialogNamed('Dialog aurora')).parentElement).toBe(document.body);

      // Opened again with nothing on the window, it is the pane's.
      pressKey('Escape', document.body);
      await settle(fixture);
      expect(dialogNamed('Dialog aurora')).toBeNull();
      await click(fixture, 'open-aurora');
      expect(host('right').contains(dialogNamed('Dialog aurora'))).toBe(true);
    });

    it('a dialog inside a window-wide surface opens on the window', async () => {
      const { fixture } = await renderSplit();
      await click(fixture, 'console-aurora');
      const inner = dialogNamed('Console dialog aurora')!;
      expect(overlayOf(inner).parentElement).toBe(document.body);
      expect(host('right').contains(inner)).toBe(false);
      expect(overlayOf(inner).hasAttribute('data-qt-window-layer')).toBe(true);
    });

    it('a dialog on the window answers Escape wherever focus is', async () => {
      const { fixture } = await renderSplit();
      await click(fixture, 'console-aurora');
      at('rail-field').focus();
      pressKey('Escape');
      await settle(fixture);
      expect(dialogNamed('Console dialog aurora')).toBeNull();
    });

    it('a dialog on the window stands down while its workspace tab is hidden', async () => {
      const { fixture } = mount(InTab);
      await settle(fixture);
      expect(dialogNamed('Tab dialog')).not.toBeNull();
      tabVisible.set(false);
      await settle(fixture);
      expect(dialogNamed('Tab dialog')).toBeNull();
      tabVisible.set(true);
      await settle(fixture);
      expect(overlayOf(dialogNamed('Tab dialog')).parentElement).toBe(document.body);
    });
  });
});
