/**
 * The pane dialog layer (#645): a dialog covers the workspace pane it was
 * opened from, under that pane's tab strip, and leaves the other pane, both
 * tab strips and the rail usable. The port of
 * `components/workspace/pane-dialog-layer.tsx`; the questions asked of the DOM
 * are `lib/ui/dialog-routing.ts`, shared with React.
 *
 * - {@link PaneDialogHost} (`qt-pane-dialog-host`): one per pane, drawn by the
 *   workspace host in the pane's content cell, above the pane's content. A
 *   dialog in that pane is moved into it. It registers itself with
 *   {@link DialogLayerService}.
 * - {@link DialogLayerService}: holds the hosts and what the workspace says of
 *   its layout ({@link dialogLayoutOf}), and answers with one
 *   {@link DialogLayer}. The workspace (phase A6) calls `setLayout` whenever
 *   its panes, front tabs, focused pane or the narrow layout change.
 * - {@link DialogPane} (`[qtDialogPane]`): says which pane a subtree's dialogs
 *   belong to and whether that pane's tab is on screen. The workspace gives
 *   every tab's view one.
 * - {@link DialogPaneForTab} (`[qtDialogPaneForTab]`): the same for a pane
 *   drawn inside another tab (the Salon's Document and Terminal panes).
 * - {@link DialogOriginScope} (`[qtDialogOrigin]`): the same for a window-level
 *   provider's dialog (New Chat), from where it was asked
 *   ({@link injectCaptureDialogOrigin}).
 * - {@link WindowDialogScope} (`[qtWindowDialogScope]`): dialogs inside a
 *   window-wide surface (the Console) open window-wide too.
 * - {@link injectDialogPlacement}: the one answer the shells read: where a
 *   dialog is placed and whether it is shown.
 *
 * Outside the workspace (setup, unlock, a page with no host) there is no
 * layer, and a dialog is placed on the window's body.
 */

import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  Directive,
  ElementRef,
  Injectable,
  InjectionToken,
  computed,
  effect,
  forwardRef,
  inject,
  input,
  linkedSignal,
  output,
  signal,
  untracked,
  type Signal,
} from '@angular/core';

import {
  paneOfFocus,
  windowLayerOpen,
  type DialogOrigin,
} from '@/lib/ui/dialog-routing';
import type { PaneId, WorkspaceState } from '@/lib/workspace/types';

// ---------------------------------------------------------------------------
// The layer: the hosts and what the dialogs need of the layout
// ---------------------------------------------------------------------------

/** What a dialog needs to know of the workspace's layout to find its pane. */
export interface DialogLayout {
  /** The pane on screen when focus is nowhere in particular. */
  focusedPane: PaneId;
  /** The pane a tab is in, or null when the tab is gone. */
  paneOfTab: (tabId: string) => PaneId | null;
  /** Whether a tab's view is on screen (`isTabShown`). */
  tabShown: (tabId: string) => boolean;
  /** Whether a pane is drawn (both are, unless narrow and split). */
  paneShown: (pane: PaneId) => boolean;
}

/** The layout, with each drawn pane's dialog host. */
export interface DialogLayer extends DialogLayout {
  hosts: Partial<Record<PaneId, HTMLElement>>;
}

/** Which panes have a dialog drawn in their host now. */
export type PaneDialogsOpen = Partial<Record<PaneId, boolean>>;

/**
 * The layout a workspace state amounts to, for the dialogs: which pane each
 * tab is in, which tabs and panes are on screen. A narrow, split workspace
 * shows only the focused pane.
 */
export function dialogLayoutOf(state: WorkspaceState, narrow: boolean): DialogLayout {
  const leftTabs = state.panes.left.order;
  const rightTabs = state.panes.right?.order ?? [];
  const split = state.panes.right !== null;
  const focused: PaneId = state.focusedPane === 'right' && split ? 'right' : 'left';
  const leftActive = state.panes.left.activeTabId ?? null;
  const rightActive = state.panes.right?.activeTabId ?? null;

  const paneOfTab = (tabId: string): PaneId | null =>
    leftTabs.includes(tabId) ? 'left' : rightTabs.includes(tabId) ? 'right' : null;
  const paneShown = (pane: PaneId): boolean => {
    if (pane === 'right' && !split) return false;
    return !narrow || !split || pane === focused;
  };
  const tabShown = (tabId: string): boolean => {
    const pane = paneOfTab(tabId);
    if (!pane) return false;
    const active = pane === 'left' ? leftActive : rightActive;
    return active === tabId && paneShown(pane);
  };
  return { focusedPane: focused, paneOfTab, tabShown, paneShown };
}

/**
 * The dialog layer of the app: the registered hosts and the workspace's
 * layout. With no host registered, or no workspace, there is no layer and
 * dialogs use the window.
 */
@Injectable({ providedIn: 'root' })
export class DialogLayerService {
  private readonly hosts = signal<Partial<Record<PaneId, HTMLElement>>>({});
  private readonly layout = signal<DialogLayout | null>(null);
  private readonly openPanes = signal<PaneDialogsOpen>({});

  /** The layer, or null outside the workspace (dialogs then use the body). */
  readonly layer: Signal<DialogLayer | null> = computed(() => {
    const layout = this.layout();
    const hosts = this.hosts();
    if (!layout || (!hosts.left && !hosts.right)) return null;
    return { ...layout, hosts };
  });

  /**
   * Whether each pane has a dialog drawn over it (a modal, a confirmation, an
   * open slide-over). The page toolbar reads it: while the tab in front has a
   * dialog over its pane, that tab's toolbar actions are disabled.
   */
  readonly paneDialogsOpen: Signal<PaneDialogsOpen> = this.openPanes.asReadonly();

  /** The workspace's layout, from {@link dialogLayoutOf}; null when the workspace goes. */
  setLayout(layout: DialogLayout | null): void {
    this.layout.set(layout);
  }

  /** A pane's host arrived (its element) or went (null). */
  registerHost(pane: PaneId, element: HTMLElement | null): void {
    this.hosts.update((hosts) => {
      if ((hosts[pane] ?? null) === element) return hosts;
      const next = { ...hosts };
      if (element) next[pane] = element;
      else delete next[pane];
      return next;
    });
  }

  /** A host reports whether a dialog is drawn in it. */
  setPaneOpen(pane: PaneId, open: boolean): void {
    this.openPanes.update((previous) => (Boolean(previous[pane]) === open ? previous : { ...previous, [pane]: open }));
  }
}

/** What in a host counts as a dialog drawn over the pane. */
const DRAWN_DIALOG = '[data-qt-modal], .qt-slide-over-panel[data-open="true"]';

// ---------------------------------------------------------------------------
// The host
// ---------------------------------------------------------------------------

/**
 * A pane's dialog host: an empty layer over the pane's content cell (grid row
 * 2, under the tab strip), above everything in the pane's views and below
 * nothing but the window-wide surfaces. It lets every press through except on
 * a dialog or its backdrop. Not drawn while its pane is not (narrow, the other
 * pane).
 */
@Component({
  selector: 'qt-pane-dialog-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: '',
  host: {
    class: 'qt-pane-dialog-host',
    'data-qt-dialog-host': '',
    '[attr.data-qt-workspace-pane]': 'pane()',
    '[attr.data-focused]': 'focused() ? "" : null',
    '[style.grid-column]': 'column()',
    '[style.grid-row]': '2',
    '[style.display]': 'drawn() ? null : "none"',
  },
})
export class PaneDialogHost {
  readonly pane = input.required<PaneId>();
  readonly column = input.required<number>();
  readonly drawn = input(true);
  readonly focused = input(false);
  /** A press inside one of the host's dialogs: the pane takes focus, as a press in its view does. */
  readonly press = output<PaneId>();

  constructor() {
    const element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const layer = inject(DialogLayerService);

    // A dialog moved here is no child of the pane's view, so the pane's own
    // press handler does not see a press in it; a capture listener does.
    const onPress = () => this.press.emit(this.pane());
    element.addEventListener('mousedown', onPress, true);

    // Whether a dialog is drawn here is read from the host itself, so a
    // confirmation mounted on its own counts too.
    let watcher: MutationObserver | null = null;
    let registered: PaneId | null = null;
    effect(() => {
      const pane = this.pane();
      untracked(() => {
        if (registered && registered !== pane) {
          layer.registerHost(registered, null);
          layer.setPaneOpen(registered, false);
        }
        registered = pane;
        layer.registerHost(pane, element);
        watcher?.disconnect();
        if (typeof MutationObserver !== 'undefined') {
          const report = () => layer.setPaneOpen(pane, element.querySelector(DRAWN_DIALOG) !== null);
          watcher = new MutationObserver(report);
          watcher.observe(element, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-open'] });
          report();
        }
      });
    });

    inject(DestroyRef).onDestroy(() => {
      element.removeEventListener('mousedown', onPress, true);
      watcher?.disconnect();
      if (registered) {
        layer.setPaneOpen(registered, false);
        layer.registerHost(registered, null);
      }
    });
  }
}

// ---------------------------------------------------------------------------
// Which pane a dialog belongs to
// ---------------------------------------------------------------------------

/** The pane a subtree's dialogs open in, and whether it (or the tab they belong to) is on screen. */
export interface DialogPaneScope {
  pane: PaneId;
  shown: boolean;
}

/** What a scope directive provides to the dialogs beneath it. */
export abstract class DialogPaneScopeSource {
  /** The scope, or null when this directive does not decide (its parent's then applies). */
  abstract readonly scope: Signal<DialogPaneScope | null>;
}

/** Gives a subtree's dialogs their pane: a tab's view, or a pane drawn inside a tab. */
@Directive({
  selector: '[qtDialogPane]',
  providers: [{ provide: DialogPaneScopeSource, useExisting: forwardRef(() => DialogPane) }],
})
export class DialogPane extends DialogPaneScopeSource {
  readonly pane = input.required<PaneId>({ alias: 'qtDialogPane' });
  /** Whether the pane's tab is on screen. */
  readonly shown = input(true, { alias: 'qtDialogPaneShown' });
  readonly scope = computed<DialogPaneScope>(() => ({ pane: this.pane(), shown: this.shown() }));
}

/**
 * The pane and visibility a dialog asked for from `origin` resolves to now. A
 * dialog bound to a tab follows the tab and shows while it does; one bound to
 * a pane shows while the pane does. When the tab is gone, the pane decides;
 * when the pane is gone too (the split closed), the focused pane does, for
 * where it is drawn and for whether it is.
 */
function resolveOrigin(layer: DialogLayer, origin: DialogOrigin): DialogPaneScope {
  const tabPane = origin.tabId ? layer.paneOfTab(origin.tabId) : null;
  if (tabPane && origin.tabId) {
    return { pane: tabPane, shown: layer.tabShown(origin.tabId) };
  }
  const pane = origin.pane && layer.hosts[origin.pane] ? origin.pane : layer.focusedPane;
  return { pane, shown: layer.paneShown(pane) };
}

/**
 * Where a dialog with no tab is being asked for, now: the pane of the focused
 * element when it is in the workspace, else the focused pane. Bound to the
 * pane, not a tab, so switching that pane's tab never hides it. Read at the
 * moment of asking and kept while the dialog is open.
 */
function captureOrigin(layer: DialogLayer | null): DialogOrigin | null {
  if (!layer) return null;
  return { tabId: null, pane: paneOfFocus() ?? layer.focusedPane };
}

/**
 * For a window-level provider: returns a function that reads where a dialog
 * is being asked for: the given tab, else the focused element's pane, else
 * the focused pane. Call it on every opening.
 */
export function injectCaptureDialogOrigin(): (tabId?: string | null) => DialogOrigin | null {
  const service = inject(DialogLayerService);
  return (tabId?: string | null) => {
    const current = untracked(service.layer);
    if (!current) return null;
    if (tabId) return { tabId, pane: current.paneOfTab(tabId) ?? current.focusedPane };
    return captureOrigin(current);
  };
}

/** A window-level provider's dialog, placed in the pane it was asked from. */
@Directive({
  selector: '[qtDialogOrigin]',
  providers: [{ provide: DialogPaneScopeSource, useExisting: forwardRef(() => DialogOriginScope) }],
})
export class DialogOriginScope extends DialogPaneScopeSource {
  readonly origin = input.required<DialogOrigin | null>({ alias: 'qtDialogOrigin' });
  private readonly layer = inject(DialogLayerService).layer;
  private readonly parent = inject(DialogPaneScopeSource, { skipSelf: true, optional: true });
  readonly scope = computed<DialogPaneScope | null>(() => {
    const layer = this.layer();
    const origin = this.origin();
    if (!layer || !origin) return this.parent?.scope() ?? null;
    return resolveOrigin(layer, origin);
  });
}

/** A pane drawn inside another tab (the Salon's Document and Terminal panes): its dialogs follow that tab. */
@Directive({
  selector: '[qtDialogPaneForTab]',
  providers: [{ provide: DialogPaneScopeSource, useExisting: forwardRef(() => DialogPaneForTab) }],
})
export class DialogPaneForTab extends DialogPaneScopeSource {
  readonly tabId = input.required<string | null>({ alias: 'qtDialogPaneForTab' });
  private readonly layer = inject(DialogLayerService).layer;
  private readonly parent = inject(DialogPaneScopeSource, { skipSelf: true, optional: true });
  readonly scope = computed<DialogPaneScope | null>(() => {
    const layer = this.layer();
    const tabId = this.tabId();
    const pane = layer && tabId ? layer.paneOfTab(tabId) : null;
    if (!layer || !tabId || !pane) return this.parent?.scope() ?? null;
    return { pane, shown: layer.tabShown(tabId) };
  });
}

/** True inside a window-wide surface: its dialogs open on the window. */
export const WINDOW_DIALOG_SCOPE = new InjectionToken<boolean>('qt window dialog scope', {
  providedIn: 'root',
  factory: () => false,
});

/**
 * Dialogs opened inside a window-wide surface (the Console's floating window,
 * an image viewer) open window-wide, on the body, so they paint above it.
 */
@Directive({
  selector: '[qtWindowDialogScope]',
  providers: [{ provide: WINDOW_DIALOG_SCOPE, useValue: true }],
})
export class WindowDialogScope {}

/**
 * The container an imperatively mounted dialog renders into (the dialog
 * service): a pane's host, or null for the body. Provided around the dialog
 * it mounts.
 */
export const DIALOG_TARGET = new InjectionToken<{ container: HTMLElement | null }>('qt dialog target');

/**
 * Whether the workspace tab a dialog sits in is on screen. True outside a tab.
 * The workspace's tab view (phase A6) provides it for each kept-alive tab, as
 * React's `useWorkspaceTabVisible` does.
 */
export const WORKSPACE_TAB_VISIBLE = new InjectionToken<Signal<boolean>>('qt workspace tab visible', {
  providedIn: 'root',
  factory: () => signal(true).asReadonly(),
});

/**
 * The window's own container, for the few surfaces that belong to the whole
 * window (a dialog outside the workspace, a tooltip, a floating window). A
 * dialog never reaches for it directly: {@link injectDialogPlacement} decides.
 */
export function windowContainer(): HTMLElement | null {
  return typeof document === 'undefined' ? null : document.body;
}

// ---------------------------------------------------------------------------
// The shells' one question
// ---------------------------------------------------------------------------

export interface DialogPlacement {
  /** Whether the dialog is drawn: open, and its pane (or tab) on screen. */
  shown: boolean;
  /** Where it is placed: a pane's host, or the window's body; null before there is a document. */
  container: HTMLElement | null;
}

interface Pin {
  open: boolean;
  window: boolean;
  origin: DialogOrigin | null;
}

/**
 * Where a dialog is placed and whether it is drawn: the one door for the
 * shells (`qt-modal`, `qt-slide-over-panel`). In order:
 * 1. an imperatively mounted dialog renders where it was told;
 * 2. inside a window-wide surface, with no workspace, or opened while a
 *    window-wide surface is up: the body, shown while open (and while its
 *    workspace tab is);
 * 3. in a pane scope (a tab's view, a pane drawn in a tab, a provider's
 *    origin): that pane's host, shown while the scope is;
 * 4. otherwise (the rail, the page toolbar, a dialog the app shell mounts):
 *    the pane it was asked from, read when it opens (or, opened before the
 *    workspace's hosts were there, when they arrive) and kept while it is
 *    open; shown while that pane is.
 * A pane that is gone falls back to the focused pane; with no host at all, the body.
 *
 * Call it in an injection context, with the dialog's `open` as a signal.
 */
export function injectDialogPlacement(isOpen: () => boolean): Signal<DialogPlacement> {
  const target = inject(DIALOG_TARGET, { optional: true });
  const windowScope = inject(WINDOW_DIALOG_SCOPE);
  const layerSignal = inject(DialogLayerService).layer;
  const scopeSource = inject(DialogPaneScopeSource, { optional: true });
  const tabVisible = inject(WORKSPACE_TAB_VISIBLE);
  const scopeNow = () => scopeSource?.scope() ?? null;

  // What is read at the moment of opening is kept while open. It is read when
  // the open edge is first seen (the shell's own template, before the dialog's
  // content is drawn), so before a field inside the dialog moves focus.
  // `lateOrigin` is the same reading taken later, for a dialog opened before
  // the panes' hosts registered.
  let lateOrigin: DialogOrigin | null = null;
  const pin = linkedSignal<boolean, Pin>({
    source: isOpen,
    computation: (open, previous) => {
      if (open) {
        lateOrigin = null;
        return untracked(() => {
          const layer = layerSignal();
          return {
            open: true,
            window: layer !== null && windowLayerOpen(),
            origin: scopeNow() ? null : captureOrigin(layer),
          };
        });
      }
      // Closed, a parked slide-over stays where it was.
      return { open: false, window: previous?.value.window ?? false, origin: previous?.value.origin ?? null };
    },
  });

  return computed<DialogPlacement>(() => {
    const open = isOpen();
    const pinned = pin();
    const layer = layerSignal();
    const scope = scopeNow();

    if (open && !pinned.window && pinned.origin === null && lateOrigin === null && !scope && layer !== null) {
      // Opened before the panes' hosts registered: read its pane now.
      lateOrigin = untracked(() => captureOrigin(layer));
    }
    const origin = pinned.origin ?? lateOrigin;

    const body = windowContainer();

    if (target) {
      return { shown: open, container: target.container ?? body };
    }
    if (windowScope || !layer || pinned.window) {
      return { shown: open && tabVisible(), container: body };
    }

    // A slide-over parked before its first opening waits in the left pane, so
    // it is not moved each time focus changes pane.
    const placed: DialogPaneScope = scope
      ?? (origin ? resolveOrigin(layer, origin) : { pane: 'left', shown: false });
    const host = layer.hosts[placed.pane] ?? layer.hosts[layer.focusedPane] ?? layer.hosts.left ?? null;
    return { shown: open && placed.shown, container: host ?? body };
  });
}
