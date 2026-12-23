/**
 * The plugins a host gives the editor, in the order React mounts them
 * (`LexicalComposerWrapper`, `DocumentPane`, `MarkdownLexicalEditor`). Each is
 * a function that registers on the Lexical editor; the typing aids are the
 * one copy both UIs call (`lib/editor/lexical/plugins/`). The order is part
 * of the behaviour (two handlers of one command at one priority run in the
 * order they were registered), so it is written once, here:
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

import { effect, untracked, type EnvironmentInjector } from '@angular/core'
import type { LexicalEditor } from 'lexical'

import { EMOJI_PROFILE } from '@/lib/char-insert/profiles/emoji'
import { UNICODE_PROFILE } from '@/lib/char-insert/profiles/unicode'
import {
  createPunctuationLintState,
  registerPunctuationLint,
  registerPunctuationLintHover,
} from '@/lib/editor/lexical/plugins/punctuation-lint'
import { registerSmartTypography } from '@/lib/editor/lexical/plugins/smart-typography'
import { registerTemplateTokenHighlight } from '@/lib/editor/lexical/plugins/template-token-highlight'
import { registerTextReplacement } from '@/lib/editor/lexical/plugins/text-replacement'
import type { SmartTypographyOptions } from '@/lib/smart-typography/engine'
import { EMPTY_COMPILED, type CompiledRules } from '@/lib/text-replacement/rules'

import { charTypeaheadPlugin } from './char-insert/char-typeahead-plugin'
import { docRefTypeaheadPlugin, type DocReferenceSource } from './doc-ref/doc-ref-typeahead-plugin'
import type { EditorPlugin } from './lexical-mount'
import type { MentionCharacterSource } from './mentions/mention-source'
import { mentionTypeaheadPlugin } from './mentions/mention-typeahead-plugin'
import { slashCommandPlugin, type SlashCommandHost } from './slash/slash-command-plugin'

/** What `PunctuationLintPlugin` is given: its setting and the chat's template. */
export interface PunctuationLintInputs {
  /** Whether warnings are on (the chat setting `smartTypographySettings.punctuationWarnings`, on unless set off). */
  enabled: boolean
  /**
   * The chat's template leaves narration unmarked and quotes its dialogue
   * (`isProseTemplate`): flag a draft with no dialogue, and preview narration
   * and out-of-character asides.
   */
  proseMode: boolean
}

/** What `TemplateTokenHighlightPlugin` is given. */
export interface TemplateTokenNames {
  /** The character's own name: a candidate for `{{char}}`. */
  characterName?: string | null
  /** The default partner's name: a candidate for `{{user}}`. */
  userName?: string | null
}

export interface EditorPluginOptions {
  /** Where the typeahead menus are created. */
  injector: EnvironmentInjector
  /** The `:` emoji typeahead (the chat setting `composerEmoji`). */
  emoji?: () => boolean
  /** The `\` Unicode typeahead (the chat setting `composerUnicode`). */
  unicode?: () => boolean
  /** The `@` typeahead's characters. The Salon composer only. */
  mentions?: { source: () => MentionCharacterSource | null; priorityCharacterIds: () => readonly string[] }
  /** The `/` command menu. The Salon composer only, while `composerSlashCommands` is on. */
  slashCommands?: () => SlashCommandHost | null
  /** The `#` document reference typeahead. The Salon composer only. */
  docReferences?: () => DocReferenceSource | null
  /** Dashes and ellipses as they are typed (`smartTypographySettings`). */
  smartTypography?: () => SmartTypographyOptions | null
  /** The user's text replacements, or null while they are off. */
  textReplacements?: () => CompiledRules | null
  /** Punctuation warnings and the prose-mode preview. The Salon composer only. */
  punctuationLint?: () => PunctuationLintInputs | null
  /** `{{char}}` and `{{user}}` tinted where they sit. The character page's Markdown fields. */
  templateTokens?: () => TemplateTokenNames | null
}

/**
 * A plugin whose options are read as passed (React registers it again when a
 * prop changes): registered in a reaction, so it is registered again when what
 * `register` read changes.
 */
function reregistering(
  injector: EnvironmentInjector,
  register: (editor: LexicalEditor) => (() => void) | undefined,
): EditorPlugin {
  return (editor) => {
    let unregister: (() => void) | undefined
    // An editor may well be built inside a reaction of its host's, where an effect cannot be made.
    const reaction = untracked(() =>
      effect(
        () => {
          unregister?.()
          unregister = register(editor)
        },
        { injector },
      ),
    )
    return () => {
      reaction.destroy()
      unregister?.()
    }
  }
}

let templateTokenEditors = 0

/** The plugins for `options`, in React's order. */
export function hostPlugins(options: EditorPluginOptions): EditorPlugin[] {
  const { injector } = options
  const plugins: EditorPlugin[] = []
  if (options.emoji) plugins.push(charTypeaheadPlugin({ profile: EMOJI_PROFILE, enabled: options.emoji, injector }))
  if (options.unicode) plugins.push(charTypeaheadPlugin({ profile: UNICODE_PROFILE, enabled: options.unicode, injector }))
  if (options.mentions) plugins.push(mentionTypeaheadPlugin({ ...options.mentions, injector }))
  if (options.slashCommands) plugins.push(slashCommandPlugin({ host: options.slashCommands, injector }))
  if (options.docReferences) plugins.push(docRefTypeaheadPlugin({ source: options.docReferences, injector }))

  const smartTypography = options.smartTypography
  if (smartTypography) {
    // Both rules off is the plugin switched off: it then substitutes nothing.
    plugins.push((editor) =>
      registerSmartTypography(editor, { getOptions: () => smartTypography() ?? { dashes: false, ellipsis: false } }),
    )
  }

  const textReplacements = options.textReplacements
  if (textReplacements) {
    plugins.push((editor) =>
      registerTextReplacement(editor, {
        isEnabled: () => textReplacements() !== null,
        getRules: () => textReplacements() ?? EMPTY_COMPILED,
      }),
    )
  }

  const punctuationLint = options.punctuationLint
  if (punctuationLint) {
    plugins.push((editor) => {
      const state = createPunctuationLintState()
      const painter = reregistering(injector, (e) => {
        const inputs = punctuationLint()
        return registerPunctuationLint(e, state, inputs ?? { enabled: false, proseMode: false })
      })(editor)
      const hover = registerPunctuationLintHover(editor, state)
      return () => {
        hover()
        painter()
      }
    })
  }

  const templateTokens = options.templateTokens
  if (templateTokens) {
    plugins.push((editor) => {
      // React's `useId`: this editor's key in the shared pool of ranges.
      const instanceId = `qt-template-tokens-${(templateTokenEditors += 1)}`
      return reregistering(injector, (e) => {
        const names = templateTokens()
        return names
          ? registerTemplateTokenHighlight(e, { instanceId, characterName: names.characterName, userName: names.userName })
          : undefined
      })(editor)
    })
  }
  return plugins
}
