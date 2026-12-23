/**
 * The plugins a host gives the editor, in the order React mounts their
 * Lexical counterparts (`LexicalComposerWrapper`, `DocumentPane`,
 * `MarkdownLexicalEditor`). The order is part of the behaviour, so it is
 * written once, here:
 *
 *  1. the `:` emoji and `\` Unicode typeaheads, above text replacement: `:`
 *     and a space are word boundaries for both, and a typeahead takes the key
 *     only when it commits a character;
 *  2. the `@` mention typeahead, the `/` command menu, the `#` document
 *     reference typeahead;
 *  3. smart typography, above text replacement: `.` is a trigger for both,
 *     and `...` must become an ellipsis before the word boundary is claimed;
 *  4. text replacement;
 *  5. the two painters (punctuation warnings, template tokens), which edit
 *     nothing, so their place does not matter.
 *
 * Every option is a getter read as the user types, so a setting that changes
 * takes effect without rebuilding the editor; a getter that returns null or
 * false leaves its plugin inert, and an option left out leaves it unmounted.
 * A host builds the list once (in an injection context, for `injector`) and
 * binds it to `<qt-rich-editor [plugins]>`.
 */

import type { EnvironmentInjector } from "@angular/core";
import type { Plugin } from "prosemirror-state";

import { EMOJI_PROFILE } from "@/lib/char-insert/profiles/emoji";
import { UNICODE_PROFILE } from "@/lib/char-insert/profiles/unicode";
import type { SmartTypographyOptions } from "@/lib/smart-typography/engine";
import type { CompiledRules } from "@/lib/text-replacement/rules";

import { charTypeaheadPlugin } from "./char-insert/char-typeahead-plugin";
import {
  docRefTypeaheadPlugin,
  type DocReferenceSource,
} from "./doc-ref/doc-ref-typeahead-plugin";
import type { MentionCharacterSource } from "./mentions/mention-source";
import { mentionTypeaheadPlugin } from "./mentions/mention-typeahead-plugin";
import {
  punctuationLintPlugin,
  type PunctuationLintInputs,
} from "./punctuation-lint-plugin";
import {
  slashCommandPlugin,
  type SlashCommandHost,
} from "./slash/slash-command-plugin";
import { smartTypographyPlugin } from "./smart-typography-plugin";
import {
  templateTokenPlugin,
  type TemplateTokenNames,
} from "./template-token-plugin";
import { textReplacementPlugin } from "./text-replacement-plugin";

export interface EditorPluginOptions {
  /** Where the typeahead menus are created. */
  injector: EnvironmentInjector;
  /** The `:` emoji typeahead (the chat setting `composerEmoji`). */
  emoji?: () => boolean;
  /** The `\` Unicode typeahead (the chat setting `composerUnicode`). */
  unicode?: () => boolean;
  /** The `@` typeahead's characters. The Salon composer only. */
  mentions?: {
    source: () => MentionCharacterSource | null;
    priorityCharacterIds: () => readonly string[];
  };
  /** The `/` command menu. The Salon composer only, while `composerSlashCommands` is on. */
  slashCommands?: () => SlashCommandHost | null;
  /** The `#` document reference typeahead. The Salon composer only. */
  docReferences?: () => DocReferenceSource | null;
  /** Dashes and ellipses as they are typed (`smartTypographySettings`). */
  smartTypography?: () => SmartTypographyOptions | null;
  /** The user's text replacements, or null while they are off. */
  textReplacements?: () => CompiledRules | null;
  /** Punctuation warnings and the prose-mode preview. The Salon composer only. */
  punctuationLint?: () => PunctuationLintInputs | null;
  /** `{{char}}` and `{{user}}` tinted where they sit. The character page's Markdown fields. */
  templateTokens?: () => TemplateTokenNames | null;
}

/** The plugins for `options`, in React's order. */
export function hostPlugins(options: EditorPluginOptions): Plugin[] {
  const { injector } = options;
  const plugins: Plugin[] = [];
  if (options.emoji)
    plugins.push(
      charTypeaheadPlugin({
        profile: EMOJI_PROFILE,
        enabled: options.emoji,
        injector,
      }),
    );
  if (options.unicode)
    plugins.push(
      charTypeaheadPlugin({
        profile: UNICODE_PROFILE,
        enabled: options.unicode,
        injector,
      }),
    );
  if (options.mentions)
    plugins.push(mentionTypeaheadPlugin({ ...options.mentions, injector }));
  if (options.slashCommands)
    plugins.push(slashCommandPlugin({ host: options.slashCommands, injector }));
  if (options.docReferences)
    plugins.push(
      docRefTypeaheadPlugin({ source: options.docReferences, injector }),
    );
  if (options.smartTypography)
    plugins.push(smartTypographyPlugin(options.smartTypography));
  if (options.textReplacements)
    plugins.push(textReplacementPlugin(options.textReplacements));
  if (options.punctuationLint)
    plugins.push(punctuationLintPlugin(options.punctuationLint));
  if (options.templateTokens)
    plugins.push(templateTokenPlugin(options.templateTokens));
  return plugins;
}
