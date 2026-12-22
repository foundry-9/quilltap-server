/**
 * The `#` document-reference typeahead: the port of
 * `DocReferenceTypeaheadPlugin`
 * (`components/chat/lexical/plugins/DocReferenceTypeaheadPlugin.tsx`).
 *
 * Type `#` and part of a file name, and a menu of Scriptorium documents opens
 * beneath the caret, narrowing as you type. Enter, Tab or a press takes the
 * highlighted document; what lands is a chip (a `doc_ref` node) and a space.
 * Sent in a Salon message, the chip tells the answering character which
 * document was meant; in a document it is simply a reference to another one.
 *
 * Where a trigger starts is decided in `lib/doc-references/trigger.ts`: `#`
 * must open a word and be followed by a file-name character, so a Markdown
 * heading and a bare `#` type as they always have. Matching is the server's
 * (`GET /api/v1/mount-points?action=search-files`): file names and paths
 * only, best match first. The query is debounced here, and the source keeps
 * the last list up while the next one loads, so the menu does not blink on
 * every keystroke.
 */

import { signal, type EnvironmentInjector } from '@angular/core';
import { Plugin, TextSelection } from 'prosemirror-state';

import { encodeDocReferenceUri, normalizeDocReferenceDisplay } from '@/lib/chat/parse-doc-references';
import type { DocReferenceCandidate } from '@/lib/doc-references/search';
import { findDocReferenceTrigger } from '@/lib/doc-references/trigger';

import { gluedToPreviousRun } from '../typeahead/caret-context';
import { createTypeahead, dispatchAsOwnHistoryEntry } from '../typeahead/typeahead';

/** Rows asked for; the menu scrolls with the keyboard beyond what fits. */
const MENU_LIMIT = 12;

/** How long typing must pause before the server is asked. */
const SEARCH_DEBOUNCE_MS = 120;

/** Marks the transaction that puts the chip in: one undo takes it away and gives `#query` back. */
export const DOC_REFERENCE_TAG = 'doc-reference-commit';

const LISTBOX_ID = 'qt-doc-reference-typeahead-listbox';
const EMPTY_LABEL = 'No such document upon the shelves';
const LOADING_LABEL = 'Consulting the catalogue\u2026';
const ERROR_LABEL = 'The catalogue could not be reached';

/**
 * Where the menu gets its documents. React's plugin runs the search query
 * itself (`queryKeys.mountPoints.fileSearch(term, limit)`, good for fifteen
 * seconds); a ProseMirror plugin is not in an injection context, so the
 * editor's owner supplies it. The four readers are read reactively (a signal,
 * or a function that reads signals).
 *
 * The source should keep the last list up while the next one loads, but only
 * a list for the same query still being typed (`isSameQueryInProgress`,
 * `lib/doc-references/search.ts`): a list left over from an earlier `#` is
 * never offered.
 */
export interface DocReferenceSource {
  /**
   * The term to search for now, once typing has paused: file names and paths
   * matching `term`, at most `limit`. An empty term asks for nothing (the
   * menu is closed).
   */
  search(term: string, limit: number): void;
  /** The list for the term last asked for; `undefined` while there is none. */
  results: () => readonly DocReferenceCandidate[] | undefined;
  isPending: () => boolean;
  isFetching: () => boolean;
  isError: () => boolean;
}

export interface DocRefTypeaheadOptions {
  /**
   * Where the documents come from, read live. Null wherever the typed trigger
   * is off (the `composerDocReferences` chat setting): the plugin is inert. A
   * reference already in the text is still a chip.
   */
  source: () => DocReferenceSource | null;
  /** The injector the menu is drawn in. */
  injector: EnvironmentInjector;
}

export function docRefTypeaheadPlugin(options: DocRefTypeaheadOptions): Plugin {
  /**
   * The query, settled: it follows the typed query once typing has paused. A
   * closed menu settles on the next tick rather than after the pause, so a
   * menu opened again never starts from the last one's query.
   */
  const settled = signal<string | null>(null);
  let timer: ReturnType<typeof setTimeout> | undefined;

  function settleOn(query: string | null): void {
    clearTimeout(timer);
    timer = setTimeout(
      () => {
        settled.set(query);
        options.source()?.search(query?.trim() ?? '', MENU_LIMIT);
      },
      query === null ? 0 : SEARCH_DEBOUNCE_MS,
    );
  }

  const searchTerm = () => settled()?.trim() ?? '';

  function listed(): readonly DocReferenceCandidate[] {
    if (searchTerm().length === 0) return [];
    return options.source()?.results() ?? [];
  }

  /**
   * "Loading" is only a list that has nothing to show yet: the debounce has
   * not caught up with the typing, or the first answer is still on its way.
   */
  function loading(query: string): boolean {
    const source = options.source();
    if (!source) return false;
    const waiting = query !== settled() || (searchTerm().length > 0 && (source.isPending() || source.isFetching()));
    return waiting && listed().length === 0;
  }

  const typeahead = createTypeahead<DocReferenceCandidate>({
    injector: options.injector,
    listboxId: LISTBOX_ID,
    // Paths are long and store names longer: this menu is wider than the
    // rest, and it is the store name that gives way, not the path.
    menuClass: 'qt-typeahead-menu-documents',
    enabled: () => options.source() !== null,
    trigger(context) {
      const match = findDocReferenceTrigger(context.text);
      if (!match) return null;
      return gluedToPreviousRun(context, match.start) ? null : match;
    },
    options: () => listed(),
    row: (candidate) => ({
      key: candidate.linkId,
      icon: 'file',
      label: candidate.relativePath,
      detail: candidate.mountPointName,
    }),
    emptyLabel(open) {
      if (loading(open.query)) return LOADING_LABEL;
      return options.source()?.isError() ? ERROR_LABEL : EMPTY_LABEL;
    },
    // Enter and Tab are held while the first list is still on its way, so
    // `#scen` plus Enter typed before the catalogue answers does not send the
    // draft with the fragment in it. Escape closes the menu and releases both.
    holdCommitKeys: (open) => loading(open.query),
    select(view, candidate, open) {
      const { schema } = view.state;
      // Parentheses in a path would end the Markdown link early.
      const uri = encodeDocReferenceUri(candidate.uri);
      const chip = schema.nodes['doc_ref'].create({
        mountPointId: candidate.mountPointId,
        path: candidate.relativePath,
        uri,
        displayName: normalizeDocReferenceDisplay(candidate.relativePath, uri),
      });
      // A chip is a word: it takes its trailing space with it.
      const tr = view.state.tr.replaceWith(open.from, open.to, [chip, schema.text(' ')]);
      tr.setSelection(TextSelection.create(tr.doc, open.from + chip.nodeSize + 1));
      dispatchAsOwnHistoryEntry(view, tr.setMeta(DOC_REFERENCE_TAG, true));
    },
    queryChanged: (query) => settleOn(query),
  });

  return new Plugin({
    view(view) {
      const attached = typeahead.attach(view);
      return {
        update: attached.update,
        destroy() {
          clearTimeout(timer);
          attached.destroy();
        },
      };
    },
    props: {
      handleKeyDown: (view, event) => typeahead.handleKeyDown(view, event),
      handleDOMEvents: typeahead.domEvents,
    },
  });
}
