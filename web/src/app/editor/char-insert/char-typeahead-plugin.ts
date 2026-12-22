/**
 * The editor's inline character typeahead, one implementation for two dataset
 * profiles: the port of `CharTypeaheadPlugin`
 * (`components/chat/lexical/plugins/CharTypeaheadPlugin.tsx`).
 *
 * - **Emoji**: type `:` plus at least two characters and pick an emoji by
 *   name. A closing `:` on an exact shortcode (`:smile:`) commits without the
 *   menu ever mattering.
 * - **Unicode**: type `\` plus a LaTeX name (`\to`, `\phi`) or a code point
 *   (`\u2192`). A trailing space on an exact alias (`\to `) commits without
 *   the menu ever mattering, and keeps the space.
 *
 * What it inserts is the literal character: not a shortcode, not a node, not
 * an image. That is why Markdown, export, search, embeddings and what the
 * model is sent are all untouched by it.
 *
 * Every decision (which characters match, in what order, where the trigger
 * starts and ends, whether the caret is inside math) is `lib/char-insert/`'s.
 * This file asks the questions and applies the answers.
 *
 * Place it before the text-replacement plugin: `:` and the space are word
 * boundaries there too, and this takes the key only when it commits a
 * character, so a `:` typed after a replaceable word still fires the
 * replacement.
 */

import type { EnvironmentInjector } from '@angular/core';
import { Plugin } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';

import { MENU_LIMIT } from '@/lib/char-insert/field';
import { isInsideMathSpan } from '@/lib/char-insert/math-span';
import { findTrigger } from '@/lib/char-insert/trigger';
import { charMenuEntries, charMenuRow, resolveExactChar } from '@/lib/char-insert/typeahead';
import type { CharEntry, CharProfile, TriggerMatch } from '@/lib/char-insert/types';

import { CharRecents } from '../../ui/char-recents';
import { caretContext, gluedToPreviousRun, type CaretContext } from '../typeahead/caret-context';
import { createTypeahead } from '../typeahead/typeahead';
import { commitCharOverTrigger } from './insert-char';

export interface CharTypeaheadOptions {
  /** Which dataset this instance serves. Both profiles are mounted, side by side. Fixed for the plugin's life. */
  profile: CharProfile;
  /**
   * The profile's chat setting (`composerEmoji`, `composerUnicode`), read
   * live. It gates the typed trigger only, never the picker.
   */
  enabled: () => boolean;
  /** The injector the menu is drawn in. */
  injector: EnvironmentInjector;
}

export function charTypeaheadPlugin(options: CharTypeaheadOptions): Plugin {
  const { profile, enabled, injector } = options;
  const recents = injector.get(CharRecents);

  /**
   * Start the lazy fetch, once an opener is actually in play: an instance
   * whose writer never types one never pays for the dataset. A failure is
   * silent; typing is never held up.
   */
  function ensureIndex(view: EditorView): void {
    if (profile.loader.getLoaded()) return;
    void profile.loader.load().then((loaded) => {
      // The dataset arriving is not a change of the document, so nothing else
      // would open the menu on the query already typed.
      if (loaded) typeahead.refresh(view);
    });
  }

  /** The math bail and the glued-run rule, which the menu and the commit key share. */
  function refused(context: CaretContext, match: TriggerMatch): boolean {
    if (gluedToPreviousRun(context, match.start, profile.trigger)) return true;
    // `$$\ph` is a formula being typed, not a request for φ. Checked against
    // the text through the opener but not the query: a lone opener can never
    // form a `\(` or `\[` delimiter, and a `$` glued to it (`$\ph`) must still
    // read as math rather than as a trailing currency sign.
    return profile.bailInsideMath && isInsideMathSpan(context.text.slice(0, match.start + 1));
  }

  const typeahead = createTypeahead<CharEntry, TriggerMatch>({
    injector,
    listboxId: profile.ui.listboxId,
    enabled,
    /*
     * Bail conditions, in order. They mirror text replacement's and must not
     * drift from them; 3 to 5 are the caret context's.
     *
     *   1. feature disabled       4. inside a fenced code block
     *   2. IME composition        5. inside an inline `code` run
     *   3. no collapsed selection 6. inside a math span (Unicode only)
     *                             7. dataset not loaded yet
     */
    trigger(context, view) {
      const match = findTrigger(context.text, profile.trigger);
      if (!match) return null;

      // A closed trigger (`:smile:`) is the commit key's business; if it
      // reached here the alias did not resolve, and opening a menu again on
      // the text the writer just closed would be a jack-in-the-box.
      if (match.closed) return null;
      if (refused(context, match)) return null;

      if (!profile.loader.getLoaded()) {
        ensureIndex(view);
        return null;
      }
      return match;
    },
    options(open) {
      const index = profile.loader.getLoaded();
      return index ? charMenuEntries(profile, index, open.query, MENU_LIMIT) : [];
    },
    row: (entry) => charMenuRow(profile, entry),
    emptyLabel: () => profile.ui.emptyLabel,
    select(view, entry, open) {
      // No suffix on the menu path: no commit key was swallowed, and an
      // inserted character sits against punctuation.
      commitCharOverTrigger(view, profile, entry.char, open, '', recents);
    },
  });

  /**
   * The menu-free commit key: emoji's closing `:` and Unicode's trailing
   * space, which are the same idea with different punctuation. Takes the key
   * only when it commits a character.
   */
  function handleCommitKey(view: EditorView, event: KeyboardEvent): boolean {
    const commitKey = profile.commitKey;
    if (!commitKey || event.key !== commitKey.key) return false;
    if (!enabled() || view.composing) return false;

    const index = profile.loader.getLoaded();
    if (!index) {
      // Only the emoji profile fetches from here: see `mayTriggerLoad`.
      if (commitKey.mayTriggerLoad) ensureIndex(view);
      return false;
    }

    const context = caretContext(view.state);
    if (!context) return false;

    // The commit key has not landed yet, and taking it stops it ever doing
    // so; ask about the text as it would read.
    const match = findTrigger(`${context.text}${commitKey.probeSuffix}`, profile.trigger);
    if (!match) return false;
    if (commitKey.requireClosed && !match.closed) return false;
    const from = context.start + match.start;
    // Escape on the menu dismissed this trigger: `\deg`, Escape, space must
    // not still become `° `.
    if (typeahead.isDismissed(view, from)) return false;
    if (refused(context, match)) return false;

    const entry = resolveExactChar(profile, index, match.query);
    if (!entry) return false;

    // `end` leaves the closer out, and the probe suffix is text not yet
    // typed, so the range never runs past what is there.
    commitCharOverTrigger(view, profile, entry.char, { from, to: context.start + match.end }, commitKey.insertSuffix, recents);
    return true;
  }

  return new Plugin({
    view: (view) => typeahead.attach(view),
    props: {
      handleKeyDown: (view, event) => typeahead.handleKeyDown(view, event) || handleCommitKey(view, event),
      handleDOMEvents: typeahead.domEvents,
    },
  });
}
