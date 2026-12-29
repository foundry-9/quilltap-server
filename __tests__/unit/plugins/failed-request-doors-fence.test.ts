/**
 * The doors for a request that failed (refactor 5.1, S12.P40).
 *
 * An error that says that the request was over a size limit is never called a
 * failed upstream. The host reads no words of an error that has a code, so code
 * that gives `NETWORK` to what an upstream answered must have read the words
 * first. `kindOf` in the OpenRouter plugin does; every other place that gives
 * the code has had no answer to read.
 *
 * Whether words say "over a size limit" is judged in one place on each side:
 * by the host in `lib/llm/errors.ts`, and by `findSizeLimit` in the OpenRouter
 * plugin, which cannot import the host's lists. A grid of wordings in
 * `openrouter-text-provider.test.ts` holds the two together. In the plugin a
 * word that upstreams inflect is spelled once, with all its forms.
 *
 * An answer that replaces a reply is asked for only while none of the reply has
 * been shown. `runPrimaryStream` checks that before the request-limit recovery.
 */

import ts from 'typescript'

import { defineFence, enclosingFunction, hitAt, type FenceFile, type Hit } from '../../helpers/fence'

const PLUGIN_ERRORS = 'plugins/dist/qtap-plugin-openrouter/api-error.ts'

/** Words of a size limit, however they are spaced, as they stand in a pattern. */
const SIZE_WORDS = /exceed|too\W{0,8}(?:long|large)|context\W{0,8}(?:length|size|window)|tokens?\W{0,8}limit|maximum\W{0,8}(?:context|image|file)/i
const READERS = new Set(['includes', 'startsWith', 'endsWith', 'indexOf', 'search', 'match', 'matchAll', 'RegExp', 'words'])

/** A string, a template or a regular expression as the source spells it, with `…` for what a template puts in. */
function literalText(node: ts.Node): string | undefined {
  if (ts.isTaggedTemplateExpression(node)) return literalText(node.template)
  if (ts.isStringLiteral(node) || ts.isRegularExpressionLiteral(node)) return node.text
  if (ts.isNoSubstitutionTemplateLiteral(node)) return node.rawText ?? node.text
  if (ts.isTemplateExpression(node)) return [node.head, ...node.templateSpans.map((span) => span.literal)].map((part) => part.rawText ?? part.text).join('…')
  return undefined
}

/** Every pattern that reads text for a size limit: a regular expression, or a string given to something that searches. */
function sizeLimitReaders(file: FenceFile): Hit[] {
  if (!SIZE_WORDS.test(file.code)) return []
  const hits: Hit[] = []
  const visit = (node: ts.Node): void => {
    const reads =
      ts.isRegularExpressionLiteral(node)
        ? [node]
        : (ts.isCallExpression(node) || ts.isNewExpression(node)) &&
            READERS.has(ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : node.expression.getText())
          ? [...(node.arguments ?? [])].filter((argument) => !ts.isRegularExpressionLiteral(argument))
          : []
    for (const read of reads) {
      if (SIZE_WORDS.test(literalText(read) ?? '')) {
        hits.push({ ...hitAt(file, read.getStart(), read.getWidth()), within: enclosingFunction(file, read.getStart()) })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(file.ast())
  return hits
}

/** Words that upstreams inflect, or join to others with `_`. "Tokens" may stand: a lone "token" is often a key. */
const INFLECTED = /exceed|_|\btoken\b|\b(?:limit|input|image|file|content|page|length)s?\b/i
/** Phrases that the host knows only as they stand (`lib/llm/errors.ts`). */
const FIXED_PHRASES = [
  'context…length…exceeded',
  'maximum context length',
  'request payload size exceeds',
  'request would exceed',
  'maximum (?:image (?:size|dimensions)|file size)',
]

/** Entries of `SIZE_LIMIT_PATTERNS` that spell an inflected word themselves, or are not built by `words`. */
function wordsSpelledInPlace(file: FenceFile): Hit[] {
  const spelledInPlace = (entry: ts.Expression): boolean => {
    if (!ts.isCallExpression(entry) || entry.expression.getText() !== 'words') return true
    if (ts.isIdentifier(entry.arguments[0])) return false
    // Without the letter of a `\b`, which would join the word after it.
    const source = (literalText(entry.arguments[0]) ?? 'exceed').replace(/\\b/g, ' ')
    return INFLECTED.test(FIXED_PHRASES.reduce((left, phrase) => left.replace(phrase, ''), source))
  }
  const hits: Hit[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && node.name.getText() === 'SIZE_LIMIT_PATTERNS') {
      const entries = node.initializer && ts.isArrayLiteralExpression(node.initializer) ? node.initializer.elements : [node]
      for (const entry of entries) {
        if (entry === node || spelledInPlace(entry as ts.Expression)) hits.push(hitAt(file, entry.getStart(), entry.getWidth()))
      }
      return
    }
    ts.forEachChild(node, visit)
  }
  visit(file.ast())
  return hits
}

defineFence({
  name: 'errors coded as a failed upstream',
  door: "no code for an error status (errorCodeForStatus), so that the host reads the words; or, in the OpenRouter plugin, failureInAnswer and failureOfResponse",
  roots: ['plugins/dist', 'packages/plugin-sdk/src'],
  sees: ['plugins/dist/qtap-plugin-openrouter/api-error.ts', 'packages/plugin-sdk/src/openai-compatible.ts'],
  exclude: [/\/node_modules\//, /^packages\/plugin-sdk\/dist\//],
  find: [/\bPLUGIN_ERROR_CODES(?:\.NETWORK\b|\[\s*['"`]NETWORK['"`]\s*\])/, /\bcode\s*[:=]\s*['"`]NETWORK['"`]/, /\bpluginError\(\s*['"`]NETWORK['"`]/],
  allowed: {
    'plugins/dist/qtap-plugin-openrouter/api-error.ts#kindOf': 'the door itself: told whether the words name a size limit',
    'packages/plugin-sdk/src/openai-compatible.ts#contractCodeFor': 'the connection failed or timed out, so there was no answer to read',
    'packages/plugin-sdk/src/runtime/providers/embedding-client.ts': 'the fetch itself threw, so there was no answer to read',
  },
  catches: [
    'if (response.status >= 500) throw pluginError(PLUGIN_ERROR_CODES.NETWORK, body)',
    "throw pluginError('NETWORK', body)",
    "throw Object.assign(new Error(body), { code: 'NETWORK' })",
    "error.code = 'NETWORK'",
  ],
  passes: ['const code = errorCodeForStatus(response.status)', "if (error.code === 'NETWORK') return true"],
})

defineFence({
  name: 'words read for a size limit',
  door: 'isTokenLimitError and isContentLimitError (lib/llm/errors.ts); in the OpenRouter plugin, findSizeLimit',
  roots: ['lib', 'server', 'plugins/dist', 'packages/plugin-sdk/src'],
  sees: ['lib/llm/errors.ts', PLUGIN_ERRORS],
  exclude: [/\/node_modules\//],
  find: sizeLimitReaders,
  allowed: {
    'lib/llm/errors.ts': "the host's judge, with its lists for a prompt, an attachment and a spent account",
    [PLUGIN_ERRORS]: "the plugin's judge: the list that only findSizeLimit reads",
    'lib/embedding/failure-kind.ts': { reason: 'the one judge of a text to embed, which no turn sends and no recovery answers', matches: 3 },
    'plugins/dist/qtap-plugin-llamacpp/embedding-provider.ts#parseInputTooLarge': 'reads the two numbers of one server\'s sentence, to split a text to embed',
    'lib/public-error-text.ts': 'tells words from a path when it takes a path out of a message',
    'lib/themes/drafts/service.ts#importDraftNow': 'the words of our own refusal of a theme archive',
    'server/routes/v1/chats/[id]/files/route.ts#handleUploadFile': 'the words of our own refusal of an upload',
  },
  catches: [
    'if (/maximum context length/i.test(message)) return true',
    "if (error.message.includes('too long')) return null",
    'const TOO_BIG = [/token.*limit/i, /exceeds? the maximum/i]',
    "const tooBig = new RegExp('exceeds the limit')",
  ],
  passes: ["throw new Error('The file exceeds the maximum size')", "if (error.code === 'TOO_LARGE') return true"],
})

// A second reader would skip the spelling out, the rate limit and the limits on something else.
defineFence({
  name: "the plugin's list of size limits",
  door: 'findSizeLimit',
  roots: [PLUGIN_ERRORS],
  sees: [PLUGIN_ERRORS],
  find: /\bSIZE_LIMIT_PATTERNS\b/,
  allowed: {
    [`${PLUGIN_ERRORS}#findSizeLimit`]: { reason: 'the door itself, the one reader of the list', matches: 1 },
    [PLUGIN_ERRORS]: { reason: 'the list, where it is written', matches: 1 },
  },
  catches: ['const tooBig = SIZE_LIMIT_PATTERNS.some((pattern) => pattern.test(message))'],
  passes: ['const tooBig = findSizeLimit([message])'],
})

defineFence({
  name: 'inflected words of a size limit',
  door: 'the words above SIZE_LIMIT_PATTERNS (EXCEED, LIMIT, TOKEN, INPUT, …), which hold every form',
  roots: [PLUGIN_ERRORS],
  sees: [PLUGIN_ERRORS],
  find: wordsSpelledInPlace,
  catches: [
    'const SIZE_LIMIT_PATTERNS = [words(String.raw`${ATTACHMENT}${upTo(40)}exceeds?${upTo(40)}maximum`)]',
    'const SIZE_LIMIT_PATTERNS = [/\\btokens? limit\\b/gi]',
    "const SIZE_LIMIT_PATTERNS = [words('image is too large')]",
  ],
  passes: ['const SIZE_LIMIT_PATTERNS = [words(String.raw`${ATTACHMENT}${upTo(40)}${EXCEED}${upTo(40)}maximum`), words(TOKEN_LIMIT)]'],
})

defineFence({
  name: 'request-limit recovery',
  door: 'runPrimaryStream, which starts it only while no text has been shown',
  roots: ['lib', 'server'],
  sees: ['lib/services/chat-message/primary-stream.service.ts', 'server/main.ts'],
  find: /\battemptRequestLimitRecovery\(/,
  allowed: {
    'lib/services/chat-message/recovery.service.ts': 'defines the recovery itself',
    'lib/services/chat-message/primary-stream.service.ts#runPrimaryStream': { reason: 'the door, behind its check of the text shown', matches: 1 },
  },
  catches: ['const result = await attemptRequestLimitRecovery({ error })'],
  passes: ["import { attemptRequestLimitRecovery } from './recovery.service'"],
})
