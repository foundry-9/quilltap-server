/**
 * Tints `{{char}}` / `{{user}}` template tokens, and the character's and the
 * partner's names, which the page's template tools can turn into them. The
 * port of `TemplateTokenHighlightPlugin`
 * (`components/markdown-editor/TemplateTokenHighlightPlugin.tsx`).
 *
 * **It never touches the text, and it adds no node to the page.** Like
 * React's, it paints with the CSS Custom Highlight API: each time the view
 * has drawn, the editable root's text nodes are scanned and the matches handed
 * to two named highlights (`qt-template-char`, `qt-template-user`) through
 * the matcher, the scan and the document-wide pool React's plugin uses
 * (`@/lib/editor/template-token-highlight`). These are deliberately not
 * ProseMirror decorations: the stylesheet has `::highlight()` rules for the
 * two names and no class. A browser without the API shows plain text.
 */

import { Plugin, PluginKey } from "prosemirror-state";

import {
  buildMatcher,
  findTemplateTokenRanges,
  pool,
  registry,
  repaint,
  type TemplateTokenMatcher,
} from "@/lib/editor/template-token-highlight";

/** The names the host knows; the tokens themselves are always tinted. */
export interface TemplateTokenNames {
  /** The character's own name: a candidate for `{{char}}`. */
  characterName?: string | null;
  /** The default partner's name: a candidate for `{{user}}`. */
  userName?: string | null;
}

/**
 * The plugin's key. It holds no state; a host whose names have changed
 * dispatches any transaction to repaint, by convention
 * `tr.setMeta(templateTokenKey, TEMPLATE_TOKEN_REFRESH)`.
 */
export const templateTokenKey = new PluginKey("template-token");
export const TEMPLATE_TOKEN_REFRESH = "refresh";

let instances = 0;

/**
 * The plugin. `getNames` is read each time the view has drawn; null (an
 * editor that takes no template highlighting) paints nothing.
 */
export function templateTokenPlugin(
  getNames: () => TemplateTokenNames | null,
): Plugin {
  return new Plugin({
    key: templateTokenKey,
    view: (view) => {
      if (!registry()) return {};
      const instanceId = `template-token-${++instances}`;
      let matcher: TemplateTokenMatcher | null = null;
      let matched: {
        characterName: string | null;
        userName: string | null;
      } | null = null;

      const scan = () => {
        const names = getNames();
        if (!names) {
          if (pool.delete(instanceId)) repaint();
          return;
        }
        const characterName = names.characterName ?? null;
        const userName = names.userName ?? null;
        // The matcher is built once per pair of names.
        if (
          !matcher ||
          matched?.characterName !== characterName ||
          matched.userName !== userName
        ) {
          matcher = buildMatcher(characterName, userName);
          matched = { characterName, userName };
        }
        pool.set(instanceId, findTemplateTokenRanges(view.dom, matcher));
        repaint();
      };

      scan();
      return {
        update: scan,
        destroy: () => {
          pool.delete(instanceId);
          repaint();
        },
      };
    },
  });
}
