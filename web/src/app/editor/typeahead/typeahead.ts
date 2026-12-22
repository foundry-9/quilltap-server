/**
 * The engine every editor typeahead (`:` and `\`, `@`, `/`, `#`) runs on: the
 * port of `LexicalTypeaheadMenuPlugin` as the React composer uses it, with the
 * additions of `GuardedTypeaheadMenuPlugin`
 * (`components/chat/lexical/typeahead/`).
 *
 * A consumer says where its trigger is, what the menu lists and what a pick
 * does; this keeps the menu in step with the caret and owns the keys:
 *
 * - **↑ / ↓** move the highlight, wrapping. **Ctrl+N / Ctrl+P** do the same,
 *   as the emacs line keys do in a macOS text field.
 * - **Enter** and **Tab** pick the highlighted row. With nothing to pick they
 *   are left alone, so a typo plus Enter still sends, unless the consumer is
 *   holding them while its list loads. Shift+Enter is a line break.
 * - **Space** picks the highlighted row, but only once the writer has moved
 *   the highlight. Before that a space means what it always has.
 * - **Escape** closes the menu and keeps it closed for that trigger: the text
 *   stays as typed, more typing does not open it again, and a consumer's
 *   menu-free commit asks `isDismissed` and stands down. Moving off the
 *   trigger clears it.
 *
 * The keys are taken through `handleKeyDown`, and only while the menu is open:
 * placed before the editor's keymaps, Enter picks an option before the
 * composer would send, and with the menu shut every key is the editor's.
 *
 * What the menu lists may come from signals (a query's data). Whatever a
 * consumer's functions read while the menu is worked out is followed, so the
 * menu redraws when it changes.
 */

import { effect, signal, untracked, type EffectRef, type EnvironmentInjector, type WritableSignal } from '@angular/core';
import { closeHistory } from 'prosemirror-history';
import type { Transaction } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';

import { caretContext, type CaretContext } from './caret-context';
import { TypeaheadMenuHost, type TriggerBox, type TypeaheadMenuRow } from './menu-host';

/** A trigger in the caret's run: offsets into `CaretContext.text` (the shape `findTrigger` returns). */
export interface TriggerSpan {
  /** Offset of the opener. */
  start: number;
  /** Offset one past the last query character. */
  end: number;
  /** The query, opener excluded. */
  query: string;
}

/** The trigger a menu is open on. */
export interface OpenTrigger<M extends TriggerSpan = TriggerSpan> {
  query: string;
  /** The document position of the opener. */
  from: number;
  /** The document position one past the last query character. */
  to: number;
  context: CaretContext;
  match: M;
}

/** How a row was picked: Enter, Tab or a moved highlight plus Space; the consumer's own Space; a press. */
export type PickedBy = 'key' | 'space' | 'pointer';

export interface TypeaheadSpec<T, M extends TriggerSpan = TriggerSpan> {
  /** The injector the menu and its reactions live in. */
  injector: EnvironmentInjector;
  /** `id` of the listbox, unique among the typeaheads of one editor. */
  listboxId: string;
  /** An extra class on the menu surface. */
  menuClass?: string;
  /** Whether the typeahead is on. Read on every change; off, it does nothing at all. */
  enabled: () => boolean;
  /** The trigger at the caret, or null. Runs on every change of the editor's state. */
  trigger: (context: CaretContext, view: EditorView) => M | null;
  /** What the menu lists for the open trigger, best first. */
  options: (open: OpenTrigger<M>, view: EditorView) => readonly T[];
  row: (option: T) => TypeaheadMenuRow;
  /** What the menu says when it lists nothing. */
  emptyLabel: (open: OpenTrigger<M>) => string;
  /**
   * Whether Enter and Tab are held while the menu lists nothing: a list still
   * on its way must not let Enter send the fragment as the message.
   */
  holdCommitKeys?: (open: OpenTrigger<M>) => boolean;
  /** Whether a plain Space, the highlight not moved, picks `option` (as `'space'`). */
  pickOnSpace?: (open: OpenTrigger<M>, option: T | undefined) => boolean;
  /** Apply a pick. The menu is already closed. */
  select: (view: EditorView, option: T, open: OpenTrigger<M>, by: PickedBy) => void;
  /** The menu opened, or closed. */
  openChanged?: (open: boolean, view: EditorView) => void;
  /** The open trigger's query changed; null when the menu closed. */
  queryChanged?: (query: string | null, view: EditorView) => void;
}

export interface Typeahead<M extends TriggerSpan = TriggerSpan> {
  /** For the plugin's `view`: mounts the typeahead on an editor view. */
  attach(view: EditorView): { update: (view: EditorView) => void; destroy: () => void };
  /** For the plugin's `handleKeyDown`: the open menu's keys. */
  handleKeyDown(view: EditorView, event: KeyboardEvent): boolean;
  /** For the plugin's `handleDOMEvents`. */
  domEvents: {
    blur: (view: EditorView) => boolean;
    focus: (view: EditorView) => boolean;
  };
  /** Work the menu out again: something it depends on changed outside the editor's state. */
  refresh(view: EditorView): void;
  /** The trigger the menu is open on, or null. */
  openTrigger(view: EditorView): OpenTrigger<M> | null;
  /** Whether the writer pressed Escape on the trigger whose opener is at `from`. */
  isDismissed(view: EditorView, from: number): boolean;
}

/**
 * Dispatch `tr` as a history entry of its own: one undo takes it back and
 * gives the typed trigger back, and what is typed next is not folded into it.
 * React gets this from a tagged `editor.update`.
 */
export function dispatchAsOwnHistoryEntry(view: EditorView, tr: Transaction): void {
  view.dispatch(closeHistory(tr).scrollIntoView());
  view.dispatch(closeHistory(view.state.tr));
}

/** No modifier held at all: Space and the arrows mean themselves only bare. */
function isBare(event: KeyboardEvent): boolean {
  return !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
}

/** Take a key: nothing else acts on it, here or above the editor (a dialog's Escape). */
function consume(event: KeyboardEvent): true {
  event.preventDefault();
  event.stopPropagation();
  return true;
}

interface Runtime<T, M extends TriggerSpan> {
  menu: TypeaheadMenuHost;
  open: OpenTrigger<M> | null;
  options: readonly T[];
  selected: number;
  /** Whether the writer has moved the highlight since the menu opened or the query changed. */
  navigated: boolean;
  /** The opener position of the trigger the writer pressed Escape on, if any. */
  dismissed: number | null;
  /** The editor lost focus; the menu waits for it to come back. */
  blurred: boolean;
  /** Bumped by every change of the editor, so the reaction below reads what the menu now depends on. */
  pulse: WritableSignal<number>;
  watch: EffectRef | null;
  stopFollowing: (() => void) | null;
  destroyed: boolean;
}

export function createTypeahead<T, M extends TriggerSpan = TriggerSpan>(spec: TypeaheadSpec<T, M>): Typeahead<M> {
  // Per view, not per plugin: a plugin outlives the views of the states it is
  // in, and may be in two editors at once.
  const runtimes = new WeakMap<EditorView, Runtime<T, M>>();

  function triggerBox(view: EditorView, open: OpenTrigger<M>): TriggerBox {
    const start = view.coordsAtPos(open.from);
    const end = view.coordsAtPos(open.to);
    return {
      left: start.left,
      top: start.top,
      // A trigger broken across two lines hangs the menu from its first.
      width: end.top === start.top ? Math.max(end.left - start.left, 0) : 0,
      height: Math.max(start.bottom - start.top, 1),
    };
  }

  function follow(view: EditorView, runtime: Runtime<T, M>): void {
    if (runtime.stopFollowing) return;
    const window = view.dom.ownerDocument.defaultView;
    if (!window) return;
    const place = () => {
      if (runtime.open) runtime.menu.place(triggerBox(view, runtime.open));
    };
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    runtime.stopFollowing = () => {
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
      runtime.stopFollowing = null;
    };
  }

  function close(view: EditorView, runtime: Runtime<T, M>): void {
    if (!runtime.open) return;
    runtime.open = null;
    runtime.options = [];
    runtime.selected = 0;
    runtime.navigated = false;
    runtime.menu.hide();
    runtime.stopFollowing?.();
    spec.openChanged?.(false, view);
    spec.queryChanged?.(null, view);
  }

  function draw(view: EditorView, runtime: Runtime<T, M>): void {
    const open = runtime.open;
    if (!open) return;
    runtime.options = spec.options(open, view);
    if (runtime.selected >= runtime.options.length) runtime.selected = 0;
    const model = {
      rows: runtime.options.map((option) => spec.row(option)),
      selectedIndex: runtime.options.length > 0 ? runtime.selected : null,
      emptyLabel: spec.emptyLabel(open),
      listboxId: spec.listboxId,
      menuClass: spec.menuClass ?? '',
    };
    // Drawing is not something the reaction should follow.
    untracked(() => runtime.menu.show(model, triggerBox(view, open)));
  }

  /**
   * Bring the menu in step with the editor. `reacting` is the reaction's own
   * run, which must not ask for another.
   */
  function sync(view: EditorView, reacting: boolean): void {
    const runtime = runtimes.get(view);
    if (!runtime || runtime.destroyed) return;

    // `editable` follows the host's `disabled`: an editor that goes read-only
    // must not leave a live menu hanging over it.
    if (!spec.enabled() || view.composing || !view.editable) {
      runtime.dismissed = null;
      close(view, runtime);
      return;
    }

    const context = caretContext(view.state);
    const match = context ? spec.trigger(context, view) : null;
    if (!context || !match) {
      runtime.dismissed = null;
      close(view, runtime);
      return;
    }

    const from = context.start + match.start;
    if (runtime.dismissed === from || runtime.blurred) {
      close(view, runtime);
      return;
    }
    runtime.dismissed = null;

    const wasOpen = runtime.open !== null;
    const queryChanged = runtime.open?.query !== match.query;
    runtime.open = { query: match.query, from, to: context.start + match.end, context, match };
    if (!wasOpen) {
      follow(view, runtime);
      spec.openChanged?.(true, view);
    }
    if (queryChanged) {
      runtime.selected = 0;
      runtime.navigated = false;
      spec.queryChanged?.(match.query, view);
    }
    draw(view, runtime);
    if (!reacting) runtime.pulse.update((count) => count + 1);
  }

  /** The editor changed, or something outside it did: never part of whatever reaction the caller is in. */
  function syncNow(view: EditorView): void {
    untracked(() => sync(view, false));
  }

  function pick(view: EditorView, runtime: Runtime<T, M>, index: number, by: PickedBy): void {
    const option = runtime.options[index];
    const open = runtime.open;
    if (option === undefined || !open) return;
    close(view, runtime);
    spec.select(view, option, open, by);
    if (by === 'pointer') view.focus();
  }

  function move(view: EditorView, runtime: Runtime<T, M>, step: 1 | -1): void {
    const count = runtime.options.length;
    if (count === 0) return;
    runtime.selected = (runtime.selected + step + count) % count;
    draw(view, runtime);
  }

  return {
    attach(view) {
      const runtime: Runtime<T, M> = {
        menu: new TypeaheadMenuHost({
          injector: spec.injector,
          target: view.dom,
          selected: (index) => pick(view, runtime, index, 'pointer'),
          highlighted: (index) => {
            if (!runtime.open || runtime.selected === index) return;
            runtime.selected = index;
            draw(view, runtime);
          },
        }),
        open: null,
        options: [],
        selected: 0,
        navigated: false,
        dismissed: null,
        blurred: false,
        pulse: signal(0),
        watch: null,
        stopFollowing: null,
        destroyed: false,
      };
      runtimes.set(view, runtime);

      // Whatever the consumer read to work the menu out (its switch, a
      // query's data) is followed from here: when it changes, the menu is
      // worked out again. The pulse makes the reaction read afresh after the
      // editor itself changed, since what is read depends on the trigger.
      // An editor may well be built inside a reaction of its host's, where an
      // effect cannot be made.
      runtime.watch = untracked(() =>
        effect(
          () => {
            runtime.pulse();
            sync(view, true);
          },
          { injector: spec.injector },
        ),
      );
      syncNow(view);

      return {
        update: syncNow,
        destroy: () => {
          runtime.destroyed = true;
          runtime.watch?.destroy();
          close(view, runtime);
          runtimes.delete(view);
        },
      };
    },

    handleKeyDown(view, event) {
      const runtime = runtimes.get(view);
      if (!runtime?.open || view.composing) return false;
      const open = runtime.open;
      const highlighted = runtime.options[runtime.selected];
      const { key } = event;

      if (key === 'ArrowDown' || key === 'ArrowUp') {
        if (event.ctrlKey || event.metaKey) return false;
        if (isBare(event)) runtime.navigated = true;
        // An empty menu still takes the arrows: it is on screen, and the
        // caret must not wander off its trigger behind it.
        move(view, runtime, key === 'ArrowDown' ? 1 : -1);
        return consume(event);
      }

      const lower = key.toLowerCase();
      if ((lower === 'n' || lower === 'p') && event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
        runtime.navigated = true;
        move(view, runtime, lower === 'n' ? 1 : -1);
        return consume(event);
      }

      const held = highlighted === undefined && (spec.holdCommitKeys?.(open) ?? false);

      if (key === ' ' && isBare(event)) {
        if (runtime.navigated) {
          // Tab's meaning: pick the highlighted row.
          if (highlighted !== undefined) {
            pick(view, runtime, runtime.selected, 'key');
            return consume(event);
          }
          return held;
        }
        if (spec.pickOnSpace?.(open, highlighted) && highlighted !== undefined) {
          pick(view, runtime, runtime.selected, 'space');
          return consume(event);
        }
        return false;
      }

      if (key === 'Escape') {
        runtime.dismissed = open.from;
        close(view, runtime);
        return consume(event);
      }

      if (key === 'Tab') {
        if (event.altKey || event.ctrlKey || event.metaKey) return false;
        if (held) return true;
        if (highlighted === undefined) return false;
        pick(view, runtime, runtime.selected, 'key');
        return consume(event);
      }

      if (key === 'Enter') {
        if (held) return true;
        // Shift+Enter is a line break, menu or no menu.
        if (highlighted === undefined || event.shiftKey) return false;
        pick(view, runtime, runtime.selected, 'key');
        return consume(event);
      }

      return false;
    },

    domEvents: {
      // A menu at the caret of an editor nobody is typing in would hang over
      // whatever took the focus. Never takes the event: a save on blur rides it.
      blur: (view) => {
        const runtime = runtimes.get(view);
        if (runtime) {
          runtime.blurred = true;
          close(view, runtime);
        }
        return false;
      },
      focus: (view) => {
        const runtime = runtimes.get(view);
        if (runtime?.blurred) {
          runtime.blurred = false;
          syncNow(view);
        }
        return false;
      },
    },

    refresh: syncNow,
    openTrigger: (view) => runtimes.get(view)?.open ?? null,
    isDismissed: (view, from) => runtimes.get(view)?.dismissed === from,
  };
}
