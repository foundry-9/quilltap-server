/**
 * What an error from OpenRouter means.
 *
 * Once OpenRouter has answered HTTP 200, an upstream failure can only be told
 * in the body: a top-level `error` on a stream event, beside finish reason
 * `error`, or an `error` in a JSON answer, alone or beside partial content.
 * {@link failureInAnswer} is the one reader of all of them, for the chat's
 * stream and send and for pictures, so a broken answer is never taken for a
 * finished one. {@link failureOfResponse} reads an HTTP error status, whose
 * body holds the same `error`, for the same three callers.
 */

import { PLUGIN_ERROR_CODES, type PluginErrorCode } from '@quilltap/plugin-sdk';
import {
  createPluginLogger,
  errorCodeForStatus,
  ModerationRejectionError,
  pluginError,
  retryAfterMsFrom,
  toModerationRejection,
} from '@quilltap/plugin-sdk/runtime';

const logger = createPluginLogger('qtap-plugin-openrouter');

const PLUGIN_NAME = 'qtap-plugin-openrouter';

/**
 * Refusal wording OpenRouter passes through from the routed model's own
 * moderation. Mirrors the host's refusal patterns, deliberately narrow: a
 * bare 400 or "try a different prompt" stays an ordinary error.
 */
const REFUSAL_PATTERNS = [
  'content moderation',
  'content_policy',
  'content policy',
  'safety system',
  'rejected by content',
  'moderation_blocked',
  'responsible ai',
  'declined to generate',
  'blocked by safety',
  'prompt_blocked',
  'image_safety',
];
const REFUSAL_WORDS = [new RegExp(REFUSAL_PATTERNS.join('|'), 'gi')];

/** Upstream codes, as words, that mean a content refusal. */
const REFUSAL_CODES = ['content_filter', 'content_policy_violation', 'moderation_blocked'];

/** Upstream codes, as words, that mean "too often". */
const RATE_LIMIT_CODES: ReadonlySet<string> = new Set(['rate_limit_exceeded', 'rate_limit_error']);

/** Upstream codes, as words, that mean the upstream failed, not the request. */
const UPSTREAM_FAULT_CODES: ReadonlySet<string> = new Set(['server_error', 'internal_server_error', 'api_error', 'overloaded_error', 'timeout']);

/** At most `n` characters of one sentence. A full stop inside a number or a name does not end it. */
const upTo = (n: number): string => String.raw`(?:[^\n.]|\.(?=\S)){0,${n}}?`;
/** At most `n` characters of one line. */
const onLine = (n: number): string => String.raw`[^\n]{0,${n}}?`;
const words = (source: string): RegExp => new RegExp(source, 'gi');

/**
 * The words that upstreams inflect, each in every form. A pattern below never
 * spells one itself, so that no pattern knows "exceeds" and not "exceeded"
 * (`failed-request-doors-fence.test.ts`).
 */
const EXCEED = String.raw`\bexceed(?:s|ed|ing)?\b`;
/** Said of a count of tokens beside a limit. "Reached" and "hit" are left out: they are said of an allowance. */
const OVER = String.raw`(?:${EXCEED}|\b(?:over|above|beyond|(?:greater|more|larger|longer|higher) than)\b)`;
const LIMIT = String.raw`\blimits?\b`;
const SIZE = String.raw`\b(?:sizes?|lengths?|limits?)\b`;
const TOKEN = String.raw`\btokens?\b`;
/** `tokens`, or a count of them. A lone "token" may be a key. */
const TOKENS = String.raw`\b(?:tokens|token (?:counts?|lengths?|sizes?|totals?|numbers?))\b`;
const TOKEN_LIMIT = String.raw`${TOKEN}(?: (?:size|length|count|context|window|input|output|number)){0,2} ${LIMIT}`;
const INPUT = String.raw`\binputs?\b`;
const CONTENT = String.raw`\bcontents?\b`;
const ATTACHMENT = String.raw`\b(?:images?|files?|filesizes?)\b`;
const PAGES = String.raw`\bpages?\b`;

/**
 * Words that say the prompt or an attachment was over a size limit. Such a
 * request fails anywhere, so it must not carry the code of an upstream that
 * failed. The host reads them again from the message, so this list and the
 * host's (`TOKEN_LIMIT_ERROR_PATTERNS` and `CONTENT_LIMIT_ERROR_PATTERNS` in
 * `lib/llm/errors.ts`) must agree: `openrouter-text-provider.test.ts` tries a
 * grid of wordings, in every form, on both. These keep to one sentence, because
 * they are looked for in the whole of an upstream's answer, and pass over a
 * limit on something else ({@link limitsSomethingElse}). They are read only by
 * {@link findSizeLimit}, which spells names out first, so a joint is a space.
 */
const SIZE_LIMIT_PATTERNS = [
  // The prompt
  words(String.raw`context${onLine(20)}length${onLine(40)}exceeded`),
  words('maximum context length'),
  words('prompt is too long'),
  words('request too large'),
  words('request payload size exceeds'),
  words(String.raw`${INPUT}${upTo(40)}\btoo long\b`),
  words(String.raw`request would exceed${upTo(60)}(?:\bcontext\b|${TOKEN}|${SIZE})`),
  words(String.raw`${TOKENS}${upTo(40)}${EXCEED}${upTo(40)}\bmaximum\b`),
  words(String.raw`${TOKENS}${upTo(40)}${OVER}${upTo(40)}${LIMIT}`),
  words(String.raw`\bmaximum\b${upTo(80)}\btokens\b`),
  words(TOKEN_LIMIT),
  words(String.raw`\btokens\b${onLine(40)}${LIMIT}(?: is| of|:)? ?\d[\d,]*`),
  words(String.raw`\btoo many (?:\w+ )?tokens\b${upTo(60)}${LIMIT}`),
  // An attachment, or either
  words(String.raw`maximum of \d+ PDF ${PAGES}`),
  words(String.raw`too many PDF ${PAGES}`),
  words(String.raw`\bPDFs?\b${onLine(40)}\d${onLine(20)}${PAGES}${onLine(40)}\bmaximum\b`),
  words(String.raw`(?:${ATTACHMENT}|${CONTENT})${upTo(40)}\btoo large\b`),
  words(String.raw`${CONTENT}${upTo(40)}\btoo long\b`),
  words(String.raw`${ATTACHMENT}${upTo(40)}${EXCEED}${upTo(40)}\bmaximum\b`),
  words('maximum (?:image (?:size|dimensions)|file size)'),
  words(String.raw`${EXCEED}${upTo(40)}\bmaximum\b${upTo(40)}${SIZE}`),
];

/** What a limit can be on besides the size of a request: time, a queue, a server's load, or how much an account may use. */
const SOMETHING_ELSE = String.raw`(?:times?|time[\s-]?out|timed|duration|deadline|latency|took|taking|idle|wait\w*|unavailable|unresponsive|respond\w*|queued?|backlog|concurren\w*|connections?|retry|retries|attempts?|redirects?|load|memory|cpu|gpu|workers?|replicas?|quota|budget|spend\w*|credits?|hourly|daily|weekly|monthly|(?:per|an?|each) (?:second|minute|hour|day|week|month)|(?:last|past) (?:\d+ )?(?:seconds?|minutes?|hours?|days?|weeks?|months?)|\d+ ?(?:ms|milliseconds?|s|secs?|seconds?|minutes?))\b`;
/** Named in the words themselves. "Processing" and "generation" are what a server was doing, not what it was sent. */
const NAMES_SOMETHING_ELSE = new RegExp(String.raw`\b(?:processing\b|generation\b|${SOMETHING_ELSE})`, 'i');
/** Named as what the limit is on: "exceeds the maximum" + " processing time", but not "too long" + " to process in time". */
const LIMIT_ON_SOMETHING_ELSE = new RegExp(String.raw`^(?: (?:of|allowed|permitted|processing|generation|execution|request|tokens|[\d,]+))* ${SOMETHING_ELSE}`, 'i');
/** Named before: "Time to stream tokens" + " exceeds the maximum", "Daily" + " token limit". */
const SOMETHING_ELSE_BEFORE = /\b(?:(?:time|latency|interval) (?:to|between|for|per)|hourly|daily|weekly|monthly)\b[^\n.]{0,20}$/i;

/** Whether words that look like a size limit are about another kind of limit. */
function limitsSomethingElse(statement: string, start: number, end: number): boolean {
  return (
    NAMES_SOMETHING_ELSE.test(statement.slice(start, end)) ||
    LIMIT_ON_SOMETHING_ELSE.test(statement.slice(end, end + EXCERPT_AFTER)) ||
    SOMETHING_ELSE_BEFORE.test(statement.slice(Math.max(0, start - EXCERPT_BEFORE), start))
  );
}

/** Words that say "too often", which also names tokens and sizes and is not a size limit. */
const RATE_LIMIT_WORDS = /rate[\s_-]?limit|too many requests|tokens(?: per |\/)(?:s|min|hour|day|week|month)|RESOURCE_EXHAUSTED/i;

/** The most of an upstream's own error body to quote: the text is saved with a reply that broke off. */
const RAW_DETAIL_MAX = 300;

/** How much to quote around deciding words that the quoted part does not hold: a limit's figures follow it. */
const EXCERPT_BEFORE = 60;
const EXCERPT_AFTER = 120;

/** Fields that send the prompt back. What a person wrote says nothing about the error, and is not quoted. */
const PROMPT_FIELDS = ['flagged_input', 'input', 'messages', 'prompt'];

/** Fields that hold what other upstreams said of earlier attempts, which does not say what ended this one. */
const EARLIER_ATTEMPT_FIELDS = ['previous_errors'];

const UNREAD_FIELDS: ReadonlySet<string> = new Set([...PROMPT_FIELDS, ...EARLIER_ATTEMPT_FIELDS]);

/** How deep to look into an upstream's error. */
const MAX_DEPTH = 12;

interface WireError {
  code?: unknown;
  type?: unknown;
  message?: unknown;
  metadata?: { provider_name?: unknown; raw?: unknown; reasons?: unknown } | null;
}

/**
 * A part of the error with JSON in a string opened, at any depth, and the
 * unread fields left out. What lies deeper than {@link MAX_DEPTH} is left out
 * too, because it could not be checked.
 */
function readable(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) return undefined;
  if (typeof value === 'string') {
    if (!/^\s*[[{"]/.test(value)) return value.trim();
    try {
      return readable(JSON.parse(value), depth + 1);
    } catch {
      return value.trim();
    }
  }
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => readable(item, depth + 1));
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, field]) => (UNREAD_FIELDS.has(key) ? [] : [[key, readable(field, depth + 1)]])),
  );
}

function textOf(value: unknown): string {
  const read = readable(value);
  if (typeof read === 'string') return read;
  return read && typeof read === 'object' ? JSON.stringify(read) : '';
}

/** Every string in a part of the error, each on its own. */
function stringsIn(value: unknown): string[] {
  const collect = (read: unknown): string[] => {
    if (typeof read === 'string') return read ? [read] : [];
    return read && typeof read === 'object' ? Object.values(read).flatMap(collect) : [];
  };
  return collect(readable(value));
}

/** Words that decide what an error is, and the text around them. */
interface DecidingWords {
  words: string;
  excerpt: string;
}

/**
 * A statement with the parts of its names set apart, as words are:
 * `token_limit_exceeded` and `TokenLimitExceeded` read as "token limit exceeded".
 */
function spellOut(statement: string): string {
  return statement
    .replace(/(?<=[a-z\d])[_-]+(?=[a-z\d])/gi, ' ')
    .replace(/(?<=[a-z])(?=[A-Z])/g, ' ');
}

/**
 * The words that say the request was over a size limit, spelled out, or
 * undefined. The one reader of {@link SIZE_LIMIT_PATTERNS}. A rate limit, which
 * also names tokens and sizes, is none.
 */
function findSizeLimit(statements: string[]): DecidingWords | undefined {
  const spelled = statements.map(spellOut);
  if ([...statements, ...spelled].some((statement) => RATE_LIMIT_WORDS.test(statement))) return undefined;
  return findWords(spelled, SIZE_LIMIT_PATTERNS, limitsSomethingElse);
}

/** The first match of a pattern (each has the `g` flag) that `except` does not rule out. */
function findWords(
  statements: string[],
  patterns: readonly RegExp[],
  except?: (statement: string, start: number, end: number) => boolean,
): DecidingWords | undefined {
  for (const statement of statements) {
    for (const pattern of patterns) {
      pattern.lastIndex = 0;
      for (let match = pattern.exec(statement); match; match = pattern.exec(statement)) {
        const end = match.index + match[0].length;
        if (!except?.(statement, match.index, end)) {
          const excerpt = statement.slice(Math.max(0, match.index - EXCERPT_BEFORE), end + EXCERPT_AFTER).trim();
          return { words: match[0], excerpt };
        }
        // Words that count may begin inside the ones passed over.
        pattern.lastIndex = match.index + 1;
      }
    }
  }
  return undefined;
}

/**
 * `<message> (<upstream>: <its own error>)`. OpenRouter's message is often only
 * "Provider returned error", and the host reads the upstream's words to know a
 * prompt that was too long.
 */
function describe(error: WireError): string {
  const message = textOf(error.message) || 'the provider stopped with an error and gave no details';
  const raw = textOf(error.metadata?.raw).slice(0, RAW_DETAIL_MAX);
  const upstream = textOf(error.metadata?.provider_name);
  return !raw || raw === message ? message : `${message} (${upstream ? `${upstream}: ` : ''}${raw})`;
}

/**
 * The thrown form of OpenRouter's `error` value. It carries a contract code
 * where the kind is known. An error with no matching code (a malformed or
 * too-long request, an empty account, a word this plugin does not know) stays
 * a plain error, which the host classifies by its words. A request over a size
 * limit is one too when it comes with a server's code or status (L336).
 * The words are read in the whole of the error and only quoted in part.
 *
 * `http` is the answer's own status and wait, when that status was an error. It
 * stands in for a status the body does not give, or gives as a word.
 */
function errorFromWire(wire: unknown, http?: { status: number; retryAfterMs?: number }): Error {
  const error: WireError = wire && typeof wire === 'object' ? (wire as WireError) : { message: wire };
  const code = typeof error.code === 'string' || typeof error.code === 'number' ? String(error.code) : '';
  const ownStatus = /^\d{3}$/.test(code) ? Number(code) : undefined;
  const status = ownStatus ?? http?.status;

  const statements = [code, ...stringsIn(error.type), ...stringsIn(error.message), ...stringsIn(error.metadata)];
  const refusalCode = statements.find((statement) => REFUSAL_CODES.includes(statement));
  const refusalWords = refusalCode ? { words: refusalCode, excerpt: refusalCode } : findWords(statements, REFUSAL_WORDS);
  const overSizeLimit = findSizeLimit(statements);

  const label = [ownStatus === undefined ? http?.status : undefined, code].filter(Boolean).join(' ');
  const said = `OpenRouter API error: ${label ? `${label} - ` : ''}${describe(error)}`;
  // Words that decide the kind are added when they came too late in the
  // upstream's error to be quoted, in another field, or joined into a name.
  const deciding = refusalWords ?? overSizeLimit;
  const message = !deciding || said.includes(deciding.words) ? said : `${said} [${deciding.excerpt}]`;

  // Only a prompt stopped by moderation comes with the reasons it was flagged.
  const reasons = error.metadata?.reasons;
  if (Array.isArray(reasons) && reasons.length > 0) {
    return new ModerationRejectionError(message, status, reasons.map(String).join(', '), PLUGIN_NAME);
  }
  const rejection = toModerationRejection(
    { message, code: refusalCode ?? error.code, status },
    {
      pluginName: PLUGIN_NAME,
      providerName: 'OpenRouter',
      codes: REFUSAL_CODES,
      phrases: REFUSAL_PATTERNS,
      defaultReason: 'content refusal',
    },
  );
  if (rejection instanceof Error) return rejection;

  const kind = kindOf(status, code, !textOf(error.message), !!overSizeLimit);
  if (!kind && overSizeLimit) {
    logger.debug('An OpenRouter error says the request was over a size limit', {
      context: 'errorFromWire',
      status,
      upstreamCode: code || undefined,
    });
  }
  if (!kind) return new Error(message);
  return pluginError(kind, message, kind === PLUGIN_ERROR_CODES.RATE_LIMIT ? { retryAfterMs: http?.retryAfterMs } : {});
}

/**
 * The contract code that a status means, or without one an upstream's word;
 * undefined for no known kind. The one place where an upstream's answer is
 * called a failed upstream (`NETWORK`), and never when its words name a size
 * limit (`failed-request-doors-fence.test.ts`).
 */
function kindOf(status: number | undefined, code: string, noMessage: boolean, overSizeLimit: boolean): PluginErrorCode | undefined {
  const upstreamFailed = overSizeLimit ? undefined : PLUGIN_ERROR_CODES.NETWORK;
  if (status !== undefined) {
    return status === 408 || status >= 500 ? upstreamFailed : errorCodeForStatus(status);
  }
  if (RATE_LIMIT_CODES.has(code)) return PLUGIN_ERROR_CODES.RATE_LIMIT;
  return UPSTREAM_FAULT_CODES.has(code) || (!code && noMessage) ? upstreamFailed : undefined;
}

/** Whether a failure read here is a content refusal. */
export function isRefusal(failure: Error): boolean {
  return (failure as { code?: unknown }).code === PLUGIN_ERROR_CODES.MODERATION_REJECTED;
}

/**
 * The failure an HTTP 200 body or one stream event reports, ready to throw, or
 * null when it reports none.
 *
 * @param answer - The parsed JSON body, or one parsed `data:` event
 * @param context - Where it was read, for the log
 */
export function failureInAnswer(answer: unknown, context: string): Error | null {
  if (!answer || typeof answer !== 'object') return null;
  const { error, choices } = answer as { error?: unknown; choices?: unknown };
  const choice = (Array.isArray(choices) ? choices[0] : undefined) as
    | { error?: unknown; finish_reason?: unknown }
    | null
    | undefined;
  const wire = error || choice?.error;
  if (!wire && choice?.finish_reason !== 'error') return null;

  const failure = errorFromWire(wire || {});
  logger.debug('OpenRouter reported an error inside an HTTP 200 answer', {
    context,
    code: (failure as { code?: unknown }).code,
    finishReason: choice?.finish_reason,
  });
  return failure;
}

/**
 * The failure an HTTP error status reports, ready to throw. A body that is not
 * OpenRouter's JSON is quoted as it is. Log the failure's message and never the
 * body, which can quote the prompt (`metadata.flagged_input`).
 */
export async function failureOfResponse(response: Pick<Response, 'status' | 'headers' | 'text'>): Promise<Error> {
  const body = await response.text();
  let wire: unknown;
  try {
    wire = (JSON.parse(body) as { error?: unknown } | null)?.error;
  } catch {
    // A gateway's page or plain words.
  }
  const failure = errorFromWire(wire || body, {
    status: response.status,
    retryAfterMs: retryAfterMsFrom(response.headers),
  });
  logger.debug('Read an OpenRouter HTTP error', {
    context: 'failureOfResponse',
    status: response.status,
    code: (failure as { code?: unknown }).code,
    hadErrorObject: !!wire,
  });
  return failure;
}
