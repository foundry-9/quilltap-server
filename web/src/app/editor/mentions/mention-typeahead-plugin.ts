/**
 * The `@` mention typeahead: the port of `MentionTypeaheadPlugin`
 * (`components/chat/lexical/plugins/MentionTypeaheadPlugin.tsx`).
 *
 * Type `@` at the start of a word and a list of characters opens beneath the
 * caret, narrowing as you type. Enter, Tab or a press takes the highlighted
 * name (the first, unless you have arrowed elsewhere); Space does the same
 * once at least one letter follows the `@`, and keeps its space. A bare `@`
 * followed by a space is left alone: `meet me @ 5` is not a summons.
 *
 * What lands is the character's plain name. The `@` goes, with one exception:
 * at the start of a line, where `@Name: question` and `@Name? question` are
 * Carina queries. There the `@` stays for the moment and the next keystrokes
 * decide: a `:` or `?` followed by a space keeps it, anything else drops it.
 * The rule is `classifyLineStartMention` (`lib/mentions/`); this file asks and
 * applies.
 *
 * The watch on a kept `@` is the plugin's state, so it follows the line as
 * the document changes around it, and the removal is appended to the
 * keystroke that decided it: one undo takes back both.
 */

import type { EnvironmentInjector } from '@angular/core';
import { isHistoryTransaction } from 'prosemirror-history';
import type { Node as PMNode } from 'prosemirror-model';
import { Plugin, PluginKey, type Transaction } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';

import type { TriggerMatch } from '@/lib/char-insert/types';
import {
  canKeepLineStartAt,
  classifyLineStartMention,
  findMentionTrigger,
  mentionCandidatesFor,
  rankMentionCandidates,
  type LineStartMentionVerdict,
  type MentionCandidate,
} from '@/lib/mentions/mention-typeahead';

import { blockLinesText, gluedToPreviousRun, type CaretContext } from '../typeahead/caret-context';
import { createTypeahead, dispatchAsOwnHistoryEntry } from '../typeahead/typeahead';
import type { MentionCharacterSource } from './mention-source';

/** Rows visible at once; the menu scrolls with the keyboard beyond this. */
const MENU_LIMIT = 10;

const LISTBOX_ID = 'qt-mention-typeahead-listbox';
const EMPTY_LABEL = 'No such personage in the register';
const LOADING_LABEL = 'Consulting the register\u2026';
const ERROR_LABEL = 'The register could not be reached';

export interface MentionTypeaheadOptions {
  /**
   * Where the characters come from, read live. Null while the editor has no
   * `@` typeahead (anywhere but the Salon composer): the plugin is inert.
   */
  source: () => MentionCharacterSource | null;
  /** Characters to list first, read live: normally the current chat's cast. */
  priorityCharacterIds: () => readonly string[];
  /** The injector the menu is drawn in. */
  injector: EnvironmentInjector;
}

/** A line that began as a completed `@Name`. */
interface WatchedLine {
  /** The position before the line's paragraph; -1 once the paragraph is gone. */
  paragraphPos: number;
  /** Which line of the paragraph (line breaks part them). */
  lineIndex: number;
  name: string;
}

interface WatchState {
  /** The line-start `@Name` whose `@` is still awaiting its verdict. */
  pending: WatchedLine | null;
  /**
   * The last line to be judged. An undo can put it back exactly as it stood
   * while undecided; this is what arms the watch again.
   */
  lastJudged: WatchedLine | null;
  /** A line judged `strip`, whose `@` the appended transaction removes. */
  stripDue: WatchedLine | null;
}

type WatchMeta = { completed: WatchedLine } | { stripped: true };

const watchKey = new PluginKey<WatchState>('mention-typeahead-watch');

/** The trigger, and the line it opens when it opens one a Carina query can live on. */
interface MentionMatch extends TriggerMatch {
  lineStart: { paragraphPos: number; lineIndex: number } | null;
}

function follow(line: WatchedLine | null, tr: Transaction): WatchedLine | null {
  if (!line || !tr.docChanged || line.paragraphPos < 0) return line;
  const mapped = tr.mapping.mapResult(line.paragraphPos, 1);
  return { ...line, paragraphPos: mapped.deleted ? -1 : mapped.pos };
}

function paragraphAt(doc: PMNode, pos: number): PMNode | null {
  if (pos < 0 || pos >= doc.content.size) return null;
  const node = doc.nodeAt(pos);
  return node?.type.name === 'paragraph' ? node : null;
}

function readVerdict(doc: PMNode, watched: WatchedLine): LineStartMentionVerdict {
  const paragraph = paragraphAt(doc, watched.paragraphPos);
  if (!paragraph) return 'abandon';
  const line = blockLinesText(paragraph).split('\n')[watched.lineIndex] ?? '';
  return classifyLineStartMention(line, watched.name);
}

/** The position of the `@` that opens the watched line, or null when the line no longer opens with one. */
function leadingAt(doc: PMNode, watched: WatchedLine): number | null {
  const paragraph = paragraphAt(doc, watched.paragraphPos);
  if (!paragraph) return null;
  let line = 0;
  let found: number | null = null;
  let done = false;
  paragraph.forEach((child, offset) => {
    if (done) return;
    if (line === watched.lineIndex) {
      // The first node of the line: its text, or nothing if the line is empty.
      if (child.isText && child.text?.startsWith('@')) found = watched.paragraphPos + 1 + offset;
      done = true;
    } else if (child.type.name === 'line_break') {
      line += 1;
    }
  });
  return found;
}

export function mentionTypeaheadPlugin(options: MentionTypeaheadOptions): Plugin {
  const prioritySet = () => new Set(options.priorityCharacterIds());

  /**
   * The line a run starts, when it starts a line of a top-level paragraph:
   * the only place a Carina query can live. Lists, quotes, headings and table
   * cells all put Markdown before the `@`, so they never qualify.
   */
  function lineStartOf(view: EditorView, context: CaretContext): MentionMatch['lineStart'] {
    const $start = view.state.doc.resolve(context.start);
    if ($start.depth !== 1 || $start.parent.type.name !== 'paragraph' || !context.startsLine) return null;
    let lineIndex = 0;
    for (let index = 0; index < $start.index(); index += 1) {
      if ($start.parent.child(index).type.name === 'line_break') lineIndex += 1;
    }
    return { paragraphPos: $start.before(), lineIndex };
  }

  function commit(view: EditorView, character: MentionCandidate, range: { from: number; to: number }, match: MentionMatch, withSpace: boolean): void {
    const name = character.name;
    const tr = view.state.tr;

    // `@Name ` can never become a Carina query, so a Space commit drops the
    // `@` even at the start of a line, as does a name the Carina parser
    // cannot address (`Jean-Luc`, `Zoë`).
    if (match.lineStart && !withSpace && canKeepLineStartAt(name)) {
      tr.insertText(`@${name}`, range.from, range.to);
      tr.setMeta(watchKey, { completed: { ...match.lineStart, name } } satisfies WatchMeta);
    } else {
      tr.insertText(withSpace ? `${name} ` : name, range.from, range.to);
    }
    dispatchAsOwnHistoryEntry(view, tr);
  }

  const typeahead = createTypeahead<MentionCandidate, MentionMatch>({
    injector: options.injector,
    listboxId: LISTBOX_ID,
    enabled: () => options.source() !== null,
    trigger(context, view) {
      const match = findMentionTrigger(context.text);
      if (!match) return null;
      if (gluedToPreviousRun(context, match.start)) return null;

      // A just-completed line-start `@Name` is still a valid trigger; opening
      // the menu on it again would make the next Enter pick again instead of
      // send.
      const pending = watchKey.getState(view.state)?.pending;
      if (pending && match.start === 0 && match.query === pending.name) return null;

      return { ...match, lineStart: match.start === 0 ? lineStartOf(view, context) : null };
    },
    options(open) {
      // Brahma is offered only where the `@` starts a line.
      const candidates = mentionCandidatesFor(options.source()?.characters() ?? [], open.match.lineStart !== null);
      return rankMentionCandidates(candidates, open.query, prioritySet(), MENU_LIMIT);
    },
    row: (character) => ({
      key: character.id,
      glyph: '@',
      label: character.name,
      detail: prioritySet().has(character.id) ? 'in this chat' : character.title || undefined,
    }),
    emptyLabel() {
      const source = options.source();
      const listed = source?.characters() !== undefined;
      // Only a list with nothing in it yet is "loading": a cached list shows at once.
      if (source?.isPending() && !listed) return LOADING_LABEL;
      return source?.isError() && !listed ? ERROR_LABEL : EMPTY_LABEL;
    },
    // The list is still loading and has nothing to offer: Enter and Tab are
    // held rather than falling through, so `@ari` plus Enter typed before the
    // register arrives does not send `@ari` as the message. Escape closes the
    // menu and gives both keys back.
    holdCommitKeys() {
      const source = options.source();
      return source !== null && source.isPending() && source.characters() === undefined;
    },
    // A bare `@` then Space is punctuation, not a request.
    pickOnSpace: (open, option) => open.query.length > 0 && option !== undefined,
    select(view, character, open, by) {
      commit(view, character, open, open.match, by === 'space');
    },
    openChanged(open) {
      options.source()?.setActive(open);
    },
  });

  return new Plugin<WatchState>({
    key: watchKey,
    state: {
      init: () => ({ pending: null, lastJudged: null, stripDue: null }),
      /**
       * Judge the pending line-start `@` after every change. An undo or redo
       * that puts a judged line back into its undecided form (`@Name`,
       * `@Name:`) arms the watch again, so the restored `@` is judged by the
       * next keystroke rather than left standing whatever follows.
       */
      apply(tr, value, _oldState, newState) {
        let pending = follow(value.pending, tr);
        const lastJudged = follow(value.lastJudged, tr);
        let stripDue = follow(value.stripDue, tr);

        const meta = tr.getMeta(watchKey) as WatchMeta | undefined;
        if (meta && 'completed' in meta) return { pending: meta.completed, lastJudged: null, stripDue: null };
        if (meta && 'stripped' in meta) return { pending, lastJudged, stripDue: null };

        // Nothing is judged in the middle of a composition.
        if (tr.getMeta('composition') !== undefined) return { pending, lastJudged, stripDue };

        if (!pending && lastJudged && isHistoryTransaction(tr)) {
          if (readVerdict(newState.doc, lastJudged) === 'pending') pending = lastJudged;
          return { pending, lastJudged, stripDue };
        }

        if (!pending) return { pending, lastJudged, stripDue };

        const verdict = readVerdict(newState.doc, pending);
        if (verdict === 'pending') return { pending, lastJudged, stripDue };
        if (verdict === 'strip') stripDue = pending;
        return { pending: null, lastJudged: pending, stripDue };
      },
    },
    appendTransaction(_transactions, _oldState, newState) {
      const due = watchKey.getState(newState)?.stripDue;
      if (!due) return null;
      const tr = newState.tr.setMeta(watchKey, { stripped: true } satisfies WatchMeta);
      const at = leadingAt(newState.doc, due);
      if (at !== null) tr.delete(at, at + 1);
      return tr;
    },
    view: (view) => typeahead.attach(view),
    props: {
      handleKeyDown: (view, event) => typeahead.handleKeyDown(view, event),
      handleDOMEvents: typeahead.domEvents,
    },
  });
}
