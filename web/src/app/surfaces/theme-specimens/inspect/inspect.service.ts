import {
  ApplicationRef,
  DestroyRef,
  EnvironmentInjector,
  Injectable,
  computed,
  createComponent,
  effect,
  inject,
  inputBinding,
  outputBinding,
  signal,
  untracked,
  type ComponentRef,
  type Signal,
} from '@angular/core';

import { isInspectIgnored, nearestHookedElement } from '@/lib/ui/theme-inspect/dom';
import {
  SWALLOWED,
  boxOf,
  isHookClass,
  outsideInspector,
  type Box,
  type EditorBridge,
  type GalleryBridge,
} from '@/lib/ui/theme-inspect/inspect-mode';
import { hookByClass } from '@/lib/ui/theme-inspect/model';
import { buildInspectReport, type InspectReport } from '@/lib/ui/theme-inspect/report';

import { ThemeService } from '../../../theme/theme.service';
import { windowContainer } from '../../../ui/dialog-layer';
import { InspectLayer, type InspectHover } from './inspect-layer';

export type { EditorBridge, GalleryBridge };

/**
 * Calliope's inspector: inspect mode, the selection and the overlay. The port
 * of `InspectProvider` (`components/theme-inspect/InspectProvider.tsx`).
 *
 * One for the window, so the editor tab, the gallery tab and the rest of the
 * app agree on whether inspect mode is on and what is selected. Any surface
 * injects it; nothing has to be mounted for it.
 *
 * While on, pointer and mouse events are caught in the capture phase on the
 * window: moving outlines the nearest hooked element (classes only: no
 * stylesheet is read on pointer move), a click selects it and reaches nothing
 * in the app, and Escape turns the mode off. Anything inside
 * `[data-inspect-ignore]` (the inspector itself, the Atelier's panel) is left
 * alone. Turning the mode off removes every listener; the service never sets
 * a class or attribute on the page.
 *
 * The overlay and the panel are one `qt-inspect-layer`, mounted on the window
 * while there is something to draw.
 *
 * The editor and the gallery register bridges: the editor's `goToToken`, CSS
 * insert and the resolved draft; the gallery's way to show a hook. Each
 * registration returns the function that ends it.
 */
@Injectable({ providedIn: 'root' })
export class InspectService {
  private readonly theme = inject(ThemeService);
  private readonly appRef = inject(ApplicationRef);
  private readonly environment = inject(EnvironmentInjector);

  private readonly activeState = signal(false);
  private readonly selected = signal<Element | null>(null);
  private readonly selectionKey = signal(0);
  private readonly report = signal<InspectReport | null>(null);
  private readonly hover = signal<InspectHover | null>(null);
  private readonly matches = signal<readonly Element[]>([]);
  private readonly selectedBox = signal<Box | null>(null);
  private readonly matchBoxes = signal<readonly Box[]>([]);
  private readonly editorState = signal<EditorBridge | null>(null);
  private readonly gallery = signal<GalleryBridge | null>(null);
  /** A hook to reveal once the gallery it opened has registered. */
  private pending: string | null = null;
  private layer: ComponentRef<InspectLayer> | null = null;

  /** Whether inspect mode is on. */
  readonly active: Signal<boolean> = this.activeState.asReadonly();
  /** The open theme editor's bridge, or null. */
  readonly editor: Signal<EditorBridge | null> = this.editorState.asReadonly();

  // Outlines are drawn only while there is something to outline; the last measurement may be stale.
  private readonly outlining = computed(() => this.selected() !== null || this.matches().length > 0);
  private readonly shownSelectedBox = computed(() => (this.outlining() ? this.selectedBox() : null));
  private readonly shownMatchBoxes = computed(() => (this.outlining() ? this.matchBoxes() : []));
  private readonly showLayer = computed(() => this.activeState() || this.report() !== null || this.shownMatchBoxes().length > 0);
  private readonly canShowInGallery = computed(() => this.editorState() !== null || this.gallery() !== null);

  constructor() {
    // The report is built a frame after the selection, the draft or the injected CSS changed,
    // so the computed values it reads are the ones on screen. Never on pointer move.
    const resolved = computed(() => this.editorState()?.resolved ?? null);
    effect((onCleanup) => {
      const selected = this.selected();
      const draft = resolved();
      this.theme.themeRevision();
      if (!selected) return;
      const frame = requestAnimationFrame(() => {
        if (!selected.isConnected) {
          this.selected.set(null);
          this.report.set(null);
          return;
        }
        this.report.set(buildInspectReport(selected, draft));
      });
      onCleanup(() => cancelAnimationFrame(frame));
    });

    // Keep the selection's and the matches' outlines on their elements as the page scrolls or resizes.
    effect((onCleanup) => {
      const selected = this.selected();
      const matches = this.matches();
      const report = this.report();
      if (!selected && matches.length === 0) return;
      // The hooked element the report reads is the one outlined; until it is built, the one clicked.
      const outlined = report ? report.target : selected;
      let frame = 0;
      const measure = () => {
        frame = 0;
        this.selectedBox.set(outlined?.isConnected ? boxOf(outlined) : null);
        this.matchBoxes.set(matches.filter((m) => m.isConnected).map(boxOf));
      };
      const schedule = () => {
        if (!frame) frame = requestAnimationFrame(measure);
      };
      schedule();
      window.addEventListener('scroll', schedule, true);
      window.addEventListener('resize', schedule);
      onCleanup(() => {
        if (frame) cancelAnimationFrame(frame);
        window.removeEventListener('scroll', schedule, true);
        window.removeEventListener('resize', schedule);
      });
    });

    effect(() => {
      const show = this.showLayer();
      untracked(() => (show ? this.mountLayer() : this.removeLayer()));
    });

    inject(DestroyRef).onDestroy(() => {
      this.stopListening?.();
      this.removeLayer();
    });
  }

  /** Turn inspect mode on or off. */
  setActive(on: boolean): void {
    this.activeState.set(on);
    if (on) {
      this.stopListening ??= this.listen();
      return;
    }
    this.stopListening?.();
    this.stopListening = null;
    this.hover.set(null);
  }

  /** Select an element (null clears); opens the panel whether or not the mode is on. */
  select(element: Element | null): void {
    this.selected.set(element);
    this.selectionKey.update((key) => key + 1);
    this.matches.set([]);
    if (!element) this.report.set(null);
  }

  /** Select the first element carrying `className` inside `within` (the page, outside the inspector, by default). False when there is none. */
  inspectHook(className: string, within?: ParentNode): boolean {
    const root = within ?? document;
    const found = Array.from(root.querySelectorAll(`.${CSS.escape(className)}`)).find((el) => (within ? true : outsideInspector(el)));
    if (!found) return false;
    this.select(found);
    found.scrollIntoView?.({ block: 'nearest' });
    return true;
  }

  /** Outline every element on the page matching `selector`, outside the gallery's stages; returns how many. */
  showMatches(selector: string): number {
    let found: Element[] = [];
    try {
      found = Array.from(document.querySelectorAll(selector)).filter(outsideInspector);
    } catch {
      found = [];
    }
    this.matches.set(found);
    return found.length;
  }

  clearMatches(): void {
    this.matches.set([]);
  }

  /** The open theme editor offers itself; call what this returns when it goes. */
  registerEditor(bridge: EditorBridge): () => void {
    this.editorState.set(bridge);
    return () => this.editorState.update((current) => (current === bridge ? null : current));
  }

  /** The open specimen gallery offers itself; call what this returns when it goes. */
  registerGallery(bridge: GalleryBridge): () => void {
    this.gallery.set(bridge);
    // A gallery opened by "Show in the gallery" reveals the hook it was opened for.
    const pending = this.pending;
    this.pending = null;
    if (pending) requestAnimationFrame(() => bridge.reveal(pending));
    return () => this.gallery.update((current) => (current === bridge ? null : current));
  }

  /** Show a hook's specimen: in the open gallery, or by opening it from the editor. False when neither is open. */
  showInGallery(className: string): boolean {
    const gallery = untracked(this.gallery);
    if (gallery) {
      gallery.reveal(className);
      return true;
    }
    const editor = untracked(this.editorState);
    if (!editor) return false;
    this.pending = className;
    editor.openGallery();
    return true;
  }

  /** Removes inspect mode's listeners; null while it is off. */
  private stopListening: (() => void) | null = null;

  /** Pointer capture while inspect mode is on. */
  private listen(): () => void {
    let frame = 0;
    let lastTarget: Element | null = null;
    const onMove = (e: PointerEvent) => {
      lastTarget = e.target instanceof Element ? e.target : null;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const target = lastTarget;
        if (!target || isInspectIgnored(target)) {
          this.hover.set(null);
          return;
        }
        const hooked = nearestHookedElement(target, isHookClass);
        const hook = hooked ? Array.from(hooked.classList).map(hookByClass).find(Boolean) : undefined;
        this.hover.set({ box: boxOf(hooked ?? target), label: hook ? `${hook.label} · .${hook.className}` : 'No hook here' });
      });
    };
    const swallow = (e: Event) => {
      const target = e.target instanceof Element ? e.target : null;
      if (!target || isInspectIgnored(target)) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      if (e.type === 'click') this.select(target);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      this.setActive(false);
    };
    // On the window, in capture: ahead of every document-level capture listener (the workspace's link interceptor among them).
    window.addEventListener('pointermove', onMove, true);
    for (const type of SWALLOWED) window.addEventListener(type, swallow, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', onMove, true);
      for (const type of SWALLOWED) window.removeEventListener(type, swallow, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }

  private mountLayer(): void {
    if (this.layer) return;
    const layer = createComponent(InspectLayer, {
      environmentInjector: this.environment,
      bindings: [
        inputBinding('mode', this.theme.resolvedColorMode),
        inputBinding('active', this.activeState),
        inputBinding('hover', this.hover),
        inputBinding('selectedBox', this.shownSelectedBox),
        inputBinding('matchBoxes', this.shownMatchBoxes),
        inputBinding('report', this.report),
        inputBinding('selectionKey', this.selectionKey),
        inputBinding('editor', this.editorState),
        inputBinding('canShowInGallery', this.canShowInGallery),
        outputBinding<string>('shownInGallery', (className) => this.showInGallery(className)),
        outputBinding('closed', () => this.select(null)),
      ],
    });
    this.layer = layer;
    windowContainer()?.appendChild(layer.location.nativeElement as HTMLElement);
    this.appRef.attachView(layer.hostView);
  }

  private removeLayer(): void {
    const layer = this.layer;
    if (!layer) return;
    this.layer = null;
    const element = layer.location.nativeElement as HTMLElement;
    this.appRef.detachView(layer.hostView);
    layer.destroy();
    element.remove();
  }
}
