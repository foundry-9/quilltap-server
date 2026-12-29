"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// plugins/dist/qtap-plugin-openrouter/index.ts
var qtap_plugin_openrouter_exports = {};
__export(qtap_plugin_openrouter_exports, {
  default: () => qtap_plugin_openrouter_default,
  plugin: () => plugin
});
module.exports = __toCommonJS(qtap_plugin_openrouter_exports);
var import_runtime7 = require("@quilltap/plugin-sdk/runtime");

// plugins/dist/qtap-plugin-openrouter/api-error.ts
var import_plugin_sdk = require("@quilltap/plugin-sdk");
var import_runtime = require("@quilltap/plugin-sdk/runtime");
var logger = (0, import_runtime.createPluginLogger)("qtap-plugin-openrouter");
var PLUGIN_NAME = "qtap-plugin-openrouter";
var REFUSAL_PATTERNS = [
  "content moderation",
  "content_policy",
  "content policy",
  "safety system",
  "rejected by content",
  "moderation_blocked",
  "responsible ai",
  "declined to generate",
  "blocked by safety",
  "prompt_blocked",
  "image_safety"
];
var REFUSAL_WORDS = [new RegExp(REFUSAL_PATTERNS.join("|"), "gi")];
var REFUSAL_CODES = ["content_filter", "content_policy_violation", "moderation_blocked"];
var RATE_LIMIT_CODES = /* @__PURE__ */ new Set(["rate_limit_exceeded", "rate_limit_error"]);
var UPSTREAM_FAULT_CODES = /* @__PURE__ */ new Set(["server_error", "internal_server_error", "api_error", "overloaded_error", "timeout"]);
var upTo = (n) => String.raw`(?:[^\n.]|\.(?=\S)){0,${n}}?`;
var onLine = (n) => String.raw`[^\n]{0,${n}}?`;
var words = (source) => new RegExp(source, "gi");
var EXCEED = String.raw`\bexceed(?:s|ed|ing)?\b`;
var OVER = String.raw`(?:${EXCEED}|\b(?:over|above|beyond|(?:greater|more|larger|longer|higher) than)\b)`;
var LIMIT = String.raw`\blimits?\b`;
var SIZE = String.raw`\b(?:sizes?|lengths?|limits?)\b`;
var TOKEN = String.raw`\btokens?\b`;
var TOKENS = String.raw`\b(?:tokens|token (?:counts?|lengths?|sizes?|totals?|numbers?))\b`;
var TOKEN_LIMIT = String.raw`${TOKEN}(?: (?:size|length|count|context|window|input|output|number)){0,2} ${LIMIT}`;
var INPUT = String.raw`\binputs?\b`;
var CONTENT = String.raw`\bcontents?\b`;
var ATTACHMENT = String.raw`\b(?:images?|files?|filesizes?)\b`;
var PAGES = String.raw`\bpages?\b`;
var SIZE_LIMIT_PATTERNS = [
  // The prompt
  words(String.raw`context${onLine(20)}length${onLine(40)}exceeded`),
  words("maximum context length"),
  words("prompt is too long"),
  words("request too large"),
  words("request payload size exceeds"),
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
  words("maximum (?:image (?:size|dimensions)|file size)"),
  words(String.raw`${EXCEED}${upTo(40)}\bmaximum\b${upTo(40)}${SIZE}`)
];
var SOMETHING_ELSE = String.raw`(?:times?|time[\s-]?out|timed|duration|deadline|latency|took|taking|idle|wait\w*|unavailable|unresponsive|respond\w*|queued?|backlog|concurren\w*|connections?|retry|retries|attempts?|redirects?|load|memory|cpu|gpu|workers?|replicas?|quota|budget|spend\w*|credits?|hourly|daily|weekly|monthly|(?:per|an?|each) (?:second|minute|hour|day|week|month)|(?:last|past) (?:\d+ )?(?:seconds?|minutes?|hours?|days?|weeks?|months?)|\d+ ?(?:ms|milliseconds?|s|secs?|seconds?|minutes?))\b`;
var NAMES_SOMETHING_ELSE = new RegExp(String.raw`\b(?:processing\b|generation\b|${SOMETHING_ELSE})`, "i");
var LIMIT_ON_SOMETHING_ELSE = new RegExp(String.raw`^(?: (?:of|allowed|permitted|processing|generation|execution|request|tokens|[\d,]+))* ${SOMETHING_ELSE}`, "i");
var SOMETHING_ELSE_BEFORE = /\b(?:(?:time|latency|interval) (?:to|between|for|per)|hourly|daily|weekly|monthly)\b[^\n.]{0,20}$/i;
function limitsSomethingElse(statement, start, end) {
  return NAMES_SOMETHING_ELSE.test(statement.slice(start, end)) || LIMIT_ON_SOMETHING_ELSE.test(statement.slice(end, end + EXCERPT_AFTER)) || SOMETHING_ELSE_BEFORE.test(statement.slice(Math.max(0, start - EXCERPT_BEFORE), start));
}
var RATE_LIMIT_WORDS = /rate[\s_-]?limit|too many requests|tokens(?: per |\/)(?:s|min|hour|day|week|month)|RESOURCE_EXHAUSTED/i;
var RAW_DETAIL_MAX = 300;
var EXCERPT_BEFORE = 60;
var EXCERPT_AFTER = 120;
var PROMPT_FIELDS = ["flagged_input", "input", "messages", "prompt"];
var EARLIER_ATTEMPT_FIELDS = ["previous_errors"];
var UNREAD_FIELDS = /* @__PURE__ */ new Set([...PROMPT_FIELDS, ...EARLIER_ATTEMPT_FIELDS]);
var MAX_DEPTH = 12;
function readable(value, depth = 0) {
  if (depth > MAX_DEPTH) return void 0;
  if (typeof value === "string") {
    if (!/^\s*[[{"]/.test(value)) return value.trim();
    try {
      return readable(JSON.parse(value), depth + 1);
    } catch {
      return value.trim();
    }
  }
  if (!value || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => readable(item, depth + 1));
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, field]) => UNREAD_FIELDS.has(key) ? [] : [[key, readable(field, depth + 1)]])
  );
}
function textOf(value) {
  const read = readable(value);
  if (typeof read === "string") return read;
  return read && typeof read === "object" ? JSON.stringify(read) : "";
}
function stringsIn(value) {
  const collect = (read) => {
    if (typeof read === "string") return read ? [read] : [];
    return read && typeof read === "object" ? Object.values(read).flatMap(collect) : [];
  };
  return collect(readable(value));
}
function spellOut(statement) {
  return statement.replace(/(?<=[a-z\d])[_-]+(?=[a-z\d])/gi, " ").replace(/(?<=[a-z])(?=[A-Z])/g, " ");
}
function findSizeLimit(statements) {
  const spelled = statements.map(spellOut);
  if ([...statements, ...spelled].some((statement) => RATE_LIMIT_WORDS.test(statement))) return void 0;
  return findWords(spelled, SIZE_LIMIT_PATTERNS, limitsSomethingElse);
}
function findWords(statements, patterns, except) {
  for (const statement of statements) {
    for (const pattern of patterns) {
      pattern.lastIndex = 0;
      for (let match = pattern.exec(statement); match; match = pattern.exec(statement)) {
        const end = match.index + match[0].length;
        if (!except?.(statement, match.index, end)) {
          const excerpt = statement.slice(Math.max(0, match.index - EXCERPT_BEFORE), end + EXCERPT_AFTER).trim();
          return { words: match[0], excerpt };
        }
        pattern.lastIndex = match.index + 1;
      }
    }
  }
  return void 0;
}
function describe(error) {
  const message = textOf(error.message) || "the provider stopped with an error and gave no details";
  const raw = textOf(error.metadata?.raw).slice(0, RAW_DETAIL_MAX);
  const upstream = textOf(error.metadata?.provider_name);
  return !raw || raw === message ? message : `${message} (${upstream ? `${upstream}: ` : ""}${raw})`;
}
function errorFromWire(wire, http) {
  const error = wire && typeof wire === "object" ? wire : { message: wire };
  const code = typeof error.code === "string" || typeof error.code === "number" ? String(error.code) : "";
  const ownStatus = /^\d{3}$/.test(code) ? Number(code) : void 0;
  const status = ownStatus ?? http?.status;
  const statements = [code, ...stringsIn(error.type), ...stringsIn(error.message), ...stringsIn(error.metadata)];
  const refusalCode = statements.find((statement) => REFUSAL_CODES.includes(statement));
  const refusalWords = refusalCode ? { words: refusalCode, excerpt: refusalCode } : findWords(statements, REFUSAL_WORDS);
  const overSizeLimit = findSizeLimit(statements);
  const label = [ownStatus === void 0 ? http?.status : void 0, code].filter(Boolean).join(" ");
  const said = `OpenRouter API error: ${label ? `${label} - ` : ""}${describe(error)}`;
  const deciding = refusalWords ?? overSizeLimit;
  const message = !deciding || said.includes(deciding.words) ? said : `${said} [${deciding.excerpt}]`;
  const reasons = error.metadata?.reasons;
  if (Array.isArray(reasons) && reasons.length > 0) {
    return new import_runtime.ModerationRejectionError(message, status, reasons.map(String).join(", "), PLUGIN_NAME);
  }
  const rejection = (0, import_runtime.toModerationRejection)(
    { message, code: refusalCode ?? error.code, status },
    {
      pluginName: PLUGIN_NAME,
      providerName: "OpenRouter",
      codes: REFUSAL_CODES,
      phrases: REFUSAL_PATTERNS,
      defaultReason: "content refusal"
    }
  );
  if (rejection instanceof Error) return rejection;
  const kind = kindOf(status, code, !textOf(error.message), !!overSizeLimit);
  if (!kind && overSizeLimit) {
    logger.debug("An OpenRouter error says the request was over a size limit", {
      context: "errorFromWire",
      status,
      upstreamCode: code || void 0
    });
  }
  if (!kind) return new Error(message);
  return (0, import_runtime.pluginError)(kind, message, kind === import_plugin_sdk.PLUGIN_ERROR_CODES.RATE_LIMIT ? { retryAfterMs: http?.retryAfterMs } : {});
}
function kindOf(status, code, noMessage, overSizeLimit) {
  const upstreamFailed = overSizeLimit ? void 0 : import_plugin_sdk.PLUGIN_ERROR_CODES.NETWORK;
  if (status !== void 0) {
    return status === 408 || status >= 500 ? upstreamFailed : (0, import_runtime.errorCodeForStatus)(status);
  }
  if (RATE_LIMIT_CODES.has(code)) return import_plugin_sdk.PLUGIN_ERROR_CODES.RATE_LIMIT;
  return UPSTREAM_FAULT_CODES.has(code) || !code && noMessage ? upstreamFailed : void 0;
}
function isRefusal(failure) {
  return failure.code === import_plugin_sdk.PLUGIN_ERROR_CODES.MODERATION_REJECTED;
}
function failureInAnswer(answer, context) {
  if (!answer || typeof answer !== "object") return null;
  const { error, choices } = answer;
  const choice = Array.isArray(choices) ? choices[0] : void 0;
  const wire = error || choice?.error;
  if (!wire && choice?.finish_reason !== "error") return null;
  const failure = errorFromWire(wire || {});
  logger.debug("OpenRouter reported an error inside an HTTP 200 answer", {
    context,
    code: failure.code,
    finishReason: choice?.finish_reason
  });
  return failure;
}
async function failureOfResponse(response) {
  const body = await response.text();
  let wire;
  try {
    wire = JSON.parse(body)?.error;
  } catch {
  }
  const failure = errorFromWire(wire || body, {
    status: response.status,
    retryAfterMs: (0, import_runtime.retryAfterMsFrom)(response.headers)
  });
  logger.debug("Read an OpenRouter HTTP error", {
    context: "failureOfResponse",
    status: response.status,
    code: failure.code,
    hadErrorObject: !!wire
  });
  return failure;
}

// plugins/dist/qtap-plugin-openrouter/cache-breakpoints.ts
var MAX_CLAUDE_CACHE_BREAKPOINTS = 4;
var MIN_MESSAGES_FOR_MID_BREAKPOINT = 20;
var MID_BREAKPOINT_STEP = 15;
function claudeCacheControl(ttl) {
  return ttl === "1h" ? { type: "ephemeral", ttl: "1h" } : { type: "ephemeral" };
}
function markMessage(messages, index, cc) {
  const msg = messages[index];
  if (!msg) return false;
  const content = msg.content;
  if (typeof content === "string") {
    if (content.length === 0) return false;
    messages[index] = { ...msg, content: [{ type: "text", text: content, cache_control: cc }] };
    return true;
  }
  if (Array.isArray(content) && content.length > 0) {
    const last = content[content.length - 1];
    if (last?.cache_control) return true;
    if (last?.type !== "text") return false;
    messages[index] = { ...msg, content: [...content.slice(0, -1), { ...last, cache_control: cc }] };
    return true;
  }
  return false;
}
function liftAll(messages) {
  for (let i = 0; i < messages.length; i++) {
    const content = messages[i].content;
    if (typeof content === "string" && content.length > 0) {
      messages[i] = { ...messages[i], content: [{ type: "text", text: content }] };
    }
  }
}
function applyClaudeCacheBreakpoints(messages, hostMarked, ttl) {
  if (messages.length === 0) return [];
  liftAll(messages);
  const cc = claudeCacheControl(ttl);
  const placed = [];
  const tryMark = (index) => {
    if (index < 0 || placed.length >= MAX_CLAUDE_CACHE_BREAKPOINTS || placed.includes(index)) return false;
    if (messages[index]?.role === "system" && placed.length > 0) return false;
    if (!markMessage(messages, index, cc)) return false;
    placed.push(index);
    return true;
  };
  const firstSystem = messages.findIndex((m) => m.role === "system");
  if (firstSystem >= 0) tryMark(firstSystem);
  let latestUser = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user") {
      latestUser = i;
      break;
    }
  }
  const last = messages.length - 1;
  const toolLoop = latestUser >= 0 && messages.slice(latestUser + 1).some((m) => m.role === "tool");
  const variable = toolLoop ? -1 : latestUser;
  let tailIndex = -1;
  if (toolLoop && messages[last]?.role === "tool" && tryMark(last)) tailIndex = last;
  if (latestUser > firstSystem) {
    if (tryMark(latestUser - 1) && tailIndex < 0) tailIndex = latestUser - 1;
    let runStart = latestUser;
    while (runStart - 1 > firstSystem && messages[runStart - 1].role === "user") runStart--;
    for (let i = runStart - 1; i > firstSystem; i--) {
      if (messages[i].role === "system") continue;
      if (placed.includes(i) || tryMark(i)) break;
    }
  }
  for (const index of [...hostMarked].sort((a, b) => a - b)) {
    if (index !== variable) tryMark(index);
  }
  if (messages.length >= MIN_MESSAGES_FOR_MID_BREAKPOINT) {
    const stepped = Math.floor((messages.length - MID_BREAKPOINT_STEP) / MID_BREAKPOINT_STEP) * MID_BREAKPOINT_STEP;
    const role = messages[stepped]?.role;
    if (stepped > firstSystem && (tailIndex < 0 || stepped < tailIndex) && (role === "user" || role === "assistant")) {
      tryMark(stepped);
    }
  }
  return placed;
}

// plugins/dist/qtap-plugin-openrouter/openrouter-api.ts
var import_runtime2 = require("@quilltap/plugin-sdk/runtime");
var logger2 = (0, import_runtime2.createPluginLogger)("qtap-plugin-openrouter");
var OPENROUTER_API_BASE = "https://openrouter.ai/api/v1";
function openRouterHeaders(apiKey) {
  return {
    "Content-Type": "application/json",
    "Authorization": `Bearer ${apiKey}`,
    "HTTP-Referer": process.env.BASE_URL || "http://localhost:3000",
    "X-Title": "Quilltap",
    "User-Agent": (0, import_runtime2.getQuilltapUserAgent)()
  };
}
async function assertOk(response, what) {
  if (response.ok) return;
  const errorText = await response.text().catch(() => "");
  logger2.error("OpenRouter API error", { context: what, status: response.status, error: errorText });
  throw new Error(`OpenRouter API error: ${response.status} - ${errorText}`);
}
async function getModelList(path, apiKey, call, query = "") {
  const response = await fetch(`${OPENROUTER_API_BASE}${path}${query}`, {
    method: "GET",
    headers: openRouterHeaders(apiKey),
    signal: (0, import_runtime2.callSignal)(call)
  });
  await assertOk(response, `GET ${path}`);
  const payload = await response.json();
  if (!Array.isArray(payload?.data)) {
    throw new Error(`OpenRouter ${path} response had no data array`);
  }
  const models = payload.data.filter((m) => typeof m?.id === "string");
  logger2.debug("Fetched OpenRouter model list", { context: `GET ${path}`, count: models.length });
  return models;
}
function listOpenRouterModels(apiKey, call = "modelList", options = {}) {
  const query = options.outputModalities ? `?output_modalities=${encodeURIComponent(options.outputModalities)}` : "";
  return getModelList("/models", apiKey, call, query);
}

// plugins/dist/qtap-plugin-openrouter/provider.ts
var import_runtime3 = require("@quilltap/plugin-sdk/runtime");
var logger3 = (0, import_runtime3.createPluginLogger)("qtap-plugin-openrouter");
var CHAT_COMPLETIONS_URL = `${OPENROUTER_API_BASE}/chat/completions`;
function describeChatCompletionsBody(body) {
  return {
    model: body.model,
    models: body.models,
    stream: body.stream,
    messageCount: Array.isArray(body.messages) ? body.messages.length : 0,
    toolCount: Array.isArray(body.tools) ? body.tools.length : 0,
    provider: body.provider,
    plugins: body.plugins,
    responseFormat: body.response_format?.type,
    hasUser: typeof body.user === "string",
    hasSessionId: typeof body.session_id === "string",
    cacheBreakpoints: Array.isArray(body.messages) ? body.messages.filter((m) => Array.isArray(m.content) && m.content.some((p) => p?.cache_control)).length : 0,
    reasoning: body.reasoning
  };
}
function sseDataPayload(line) {
  if (!line.startsWith("data:")) return null;
  return line.slice(5).trim();
}
function reasoningDeltaText(delta) {
  if (!delta) return "";
  if (typeof delta.reasoning === "string" && delta.reasoning) return delta.reasoning;
  if (!Array.isArray(delta.reasoning_details)) return "";
  let text = "";
  for (const detail of delta.reasoning_details) {
    if (detail?.type === "reasoning.text" && typeof detail.text === "string") {
      text += detail.text;
    } else if (detail?.type === "reasoning.summary" && typeof detail.summary === "string") {
      text += detail.summary;
    } else if (detail?.type === "reasoning.summary" && typeof detail.text === "string") {
      text += detail.text;
    }
  }
  return text;
}
function isAnthropicRoutedModel(model) {
  return typeof model === "string" && /^~?anthropic\//.test(model);
}
function readOpenRouterUsage(raw) {
  return (0, import_runtime3.normalizeCacheUsage)({
    prompt: raw?.prompt_tokens,
    completion: raw?.completion_tokens,
    total: raw?.total_tokens,
    cacheReads: Number(raw?.prompt_tokens_details?.cached_tokens) || 0,
    cacheWrites: Number(raw?.prompt_tokens_details?.cache_write_tokens) || 0
  });
}
function withoutNamelessToolCalls(calls, where) {
  const named = calls.filter((call) => Boolean(call?.function?.name));
  if (named.length < calls.length) {
    logger3.debug("OpenRouter: dropped tool calls with no function name", {
      context: `OpenRouterProvider.${where}`,
      dropped: calls.length - named.length
    });
  }
  return named;
}
function resolveProviderPrefs(profileParams) {
  if (!profileParams) return void 0;
  const merged = { ...profileParams.providerPreferences ?? {} };
  if (profileParams.enableZDR === true) {
    merged.dataCollection = "deny";
  }
  return Object.keys(merged).length > 0 ? merged : void 0;
}
var SUPPORTED_IMAGE_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp"
];
var OpenRouterProvider = class {
  constructor() {
    this.supportsFileAttachments = true;
    this.supportedMimeTypes = SUPPORTED_IMAGE_MIME_TYPES;
    this.supportsWebSearch = true;
  }
  /**
   * Build the OpenAI Chat Completions content field for a message.
   * Returns a plain string when there are no image attachments, or a
   * content-parts array (text + image_url) for vision-model requests.
   */
  buildMessageContent(m) {
    const images = (m.attachments ?? []).filter(
      (a) => SUPPORTED_IMAGE_MIME_TYPES.includes(a.mimeType) && (a.data || a.url)
    );
    if (images.length === 0) return m.content;
    const parts = [];
    if (m.content) parts.push({ type: "text", text: m.content });
    for (const img of images) {
      const url = img.url ?? `data:${img.mimeType};base64,${img.data}`;
      parts.push({ type: "image_url", image_url: { url } });
    }
    return parts;
  }
  /**
   * Categorize attachments into sent (image attachments now formatted
   * inline as content parts) and failed (everything else — non-image
   * MIME types and image rows missing both data and url).
   */
  collectAttachmentResults(params) {
    const sent = [];
    const failed = [];
    for (const msg of params.messages) {
      for (const a of msg.attachments ?? []) {
        if (SUPPORTED_IMAGE_MIME_TYPES.includes(a.mimeType)) {
          if (a.data || a.url) {
            sent.push(a.id);
          } else {
            failed.push({ id: a.id, error: "Image attachment missing data and url" });
          }
        } else {
          failed.push({
            id: a.id,
            error: `OpenRouter ${a.mimeType} attachments are not yet implemented`
          });
        }
      }
    }
    return { sent, failed };
  }
  async sendMessage(params, apiKey) {
    const attachmentResults = this.collectAttachmentResults(params);
    return this.sendViaChatCompletions(params, apiKey, attachmentResults);
  }
  /** The messages that reach the wire: orphan tool messages (no toolCallId) are dropped. */
  sendableMessages(params) {
    return params.messages.filter((m) => !(m.role === "tool" && !m.toolCallId));
  }
  /**
   * Indexes, in the built `messages` array, of the messages the host flagged
   * with `cacheControl` (the summary head).
   */
  hostCacheMarks(params) {
    const marks = /* @__PURE__ */ new Set();
    this.sendableMessages(params).forEach((m, i) => {
      if (m.cacheControl?.type === "ephemeral") marks.add(i);
    });
    return marks;
  }
  /**
   * Build the OpenAI Chat Completions `messages` array: tool results keyed by
   * `tool_call_id`, assistant tool calls, and image attachments formatted
   * inline as content parts (buildMessageContent). Orphan tool messages
   * (no toolCallId) are dropped.
   */
  buildChatCompletionsMessages(params) {
    return this.sendableMessages(params).map((m) => {
      if (m.role === "tool" && m.toolCallId) {
        return { role: "tool", tool_call_id: m.toolCallId, content: m.content };
      }
      if (m.role === "assistant" && m.toolCalls && m.toolCalls.length > 0) {
        return {
          role: "assistant",
          content: m.content || null,
          tool_calls: m.toolCalls.map((tc) => ({ id: tc.id, type: tc.type, function: tc.function }))
        };
      }
      return {
        role: m.role,
        content: this.buildMessageContent(m)
      };
    });
  }
  /**
   * The one Chat Completions request body (snake_case wire shape). Both fetch
   * paths — {@link sendViaChatCompletions} and {@link streamViaChatCompletions}
   * — call this, and no field may be set on a body anywhere else; the two
   * bodies differ only in `stream`. This is what keeps ZDR, provider
   * preferences, fallbacks, structured output and web search from drifting
   * between turn shapes again (#145).
   */
  buildChatCompletionsBody(params, stream) {
    const body = {
      model: params.model,
      messages: this.buildChatCompletionsMessages(params),
      stream,
      temperature: params.temperature ?? 0.7,
      max_tokens: params.maxTokens ?? 4096,
      top_p: params.topP ?? 1,
      stop: params.stop
    };
    if (typeof params.cacheKey === "string" && params.cacheKey.length > 0) {
      body.user = params.cacheKey;
      body.prompt_cache_key = params.cacheKey;
      if (params.cacheKey.length <= 256) body.session_id = params.cacheKey;
    }
    if (params.tools && params.tools.length > 0) {
      body.tools = params.tools.map((tool) => ({
        type: "function",
        function: {
          name: tool.function?.name || tool.name,
          description: tool.function?.description || tool.description,
          parameters: tool.function?.parameters || tool.parameters
        }
      }));
      body.tool_choice = params.toolChoice ?? "auto";
    }
    if (params.webSearchEnabled) {
      body.plugins = [{ id: "web", max_results: 5 }];
    }
    if (params.responseFormat) {
      if (params.responseFormat.type === "json_schema" && params.responseFormat.jsonSchema) {
        body.response_format = {
          type: "json_schema",
          json_schema: {
            name: params.responseFormat.jsonSchema.name,
            strict: params.responseFormat.jsonSchema.strict ?? true,
            schema: params.responseFormat.jsonSchema.schema
          }
        };
      } else if (params.responseFormat.type !== "text") {
        body.response_format = { type: params.responseFormat.type };
      }
    }
    const profileParams = params.profileParameters;
    if (profileParams?.enablePromptCaching === true && isAnthropicRoutedModel(params.model)) {
      const placed = applyClaudeCacheBreakpoints(
        body.messages,
        this.hostCacheMarks(params),
        profileParams.cacheTTL
      );
      logger3.debug("Placed Claude prompt-cache breakpoints", {
        context: "OpenRouterProvider.buildChatCompletionsBody",
        model: params.model,
        ttl: profileParams.cacheTTL ?? "5m",
        breakpoints: placed
      });
    }
    if (profileParams?.fallbackModels?.length) {
      body.models = [params.model, ...profileParams.fallbackModels];
      delete body.model;
    }
    const providerPrefs = resolveProviderPrefs(profileParams);
    if (providerPrefs) {
      const provider = {};
      if (providerPrefs.order) provider.order = providerPrefs.order;
      if (providerPrefs.allowFallbacks !== void 0) provider.allow_fallbacks = providerPrefs.allowFallbacks;
      if (providerPrefs.requireParameters) provider.require_parameters = providerPrefs.requireParameters;
      if (providerPrefs.dataCollection) provider.data_collection = providerPrefs.dataCollection;
      if (providerPrefs.ignore) provider.ignore = providerPrefs.ignore;
      if (providerPrefs.only) provider.only = providerPrefs.only;
      body.provider = provider;
    }
    const reasoningEffort = profileParams?.reasoningEffort;
    body.reasoning = typeof reasoningEffort === "string" && reasoningEffort.length > 0 ? { effort: reasoningEffort, exclude: false } : { exclude: false };
    return body;
  }
  chatCompletionsHeaders(apiKey) {
    return openRouterHeaders(apiKey);
  }
  /**
   * Non-streaming send via the OpenAI Chat Completions endpoint using a direct
   * fetch, bypassing the SDK's client-side validation that rejects image
   * content-parts. Used for the vision (image attachment) send path — the
   * non-streaming counterpart to {@link streamViaChatCompletions}.
   */
  async sendViaChatCompletions(params, apiKey, attachmentResults) {
    const body = this.buildChatCompletionsBody(params, false);
    logger3.debug("OpenRouter Chat Completions send", {
      context: "OpenRouterProvider.sendViaChatCompletions",
      ...describeChatCompletionsBody(body)
    });
    let response;
    try {
      response = await fetch(CHAT_COMPLETIONS_URL, {
        method: "POST",
        headers: this.chatCompletionsHeaders(apiKey),
        body: JSON.stringify(body),
        // Non-streaming: the whole exchange is one JSON blob, so bounding the
        // entire request (headers + body) is correct.
        signal: (0, import_runtime3.buildRequestAbortSignal)(params)
      });
    } catch (error) {
      logger3.error("Error in sendViaChatCompletions", {
        context: "OpenRouterProvider.sendViaChatCompletions"
      }, error instanceof Error ? error : void 0);
      throw error;
    }
    if (!response.ok) {
      const failure2 = await failureOfResponse(response);
      logger3.error("OpenRouter API error", {
        context: "OpenRouterProvider.sendViaChatCompletions",
        status: response.status,
        error: failure2.message
      });
      throw failure2;
    }
    const data = await response.json();
    const failure = failureInAnswer(data, "OpenRouterProvider.sendViaChatCompletions");
    if (failure) {
      logger3.error("OpenRouter answered with an error", {
        context: "OpenRouterProvider.sendViaChatCompletions",
        model: params.model
      }, failure);
      throw failure;
    }
    const choice = data.choices?.[0];
    if (Array.isArray(choice?.message?.tool_calls)) {
      choice.message.tool_calls = withoutNamelessToolCalls(choice.message.tool_calls, "sendViaChatCompletions");
    }
    const content = choice?.message?.content;
    const contentStr = typeof content === "string" ? content : "";
    const refusal = typeof choice?.message?.refusal === "string" ? choice.message.refusal : "";
    const hasToolCalls = Array.isArray(choice?.message?.tool_calls) && choice.message.tool_calls.length > 0;
    const finishReason = !hasToolCalls && refusal ? "refusal" : choice?.finish_reason || null;
    const reasoningContent = reasoningDeltaText(choice?.message);
    const { usage, cacheUsage } = readOpenRouterUsage(data.usage);
    logger3.debug("OpenRouter Chat Completions send finished", {
      context: "OpenRouterProvider.sendViaChatCompletions",
      finishReason,
      refused: !!refusal,
      reasoningChars: reasoningContent.length,
      usage,
      cacheUsage,
      cost: data.usage?.cost
    });
    return {
      content: contentStr,
      finishReason,
      usage,
      raw: data,
      attachmentResults,
      ...cacheUsage ? { cacheUsage } : {},
      ...reasoningContent ? { reasoningContent } : {}
    };
  }
  /**
   * Every streaming turn — plain, tool, image — goes through the direct Chat
   * Completions fetch. The OpenRouter SDK's OpenResponses streaming helper was
   * removed upstream in its 1.5.57 release (#145).
   */
  async *streamMessage(params, apiKey) {
    const attachmentResults = this.collectAttachmentResults(params);
    yield* this.streamViaChatCompletions(params, apiKey, attachmentResults);
  }
  /**
   * Stream via the OpenAI Chat Completions endpoint using a direct fetch and
   * a small SSE reader.
   */
  async *streamViaChatCompletions(params, apiKey, attachmentResults) {
    const body = this.buildChatCompletionsBody(params, true);
    logger3.debug("OpenRouter Chat Completions stream", {
      context: "OpenRouterProvider.streamViaChatCompletions",
      ...describeChatCompletionsBody(body),
      hasImages: attachmentResults.sent.length > 0
    });
    try {
      const response = await (0, import_runtime3.openWithFirstByteTimeout)(
        (0, import_runtime3.resolveRequestTimeoutMs)(params),
        (signal) => fetch(CHAT_COMPLETIONS_URL, {
          method: "POST",
          headers: this.chatCompletionsHeaders(apiKey),
          body: JSON.stringify(body),
          signal
        })
      );
      if (!response.ok) {
        const failure = await failureOfResponse(response);
        logger3.error("OpenRouter API error", {
          context: "OpenRouterProvider.streamViaChatCompletions",
          status: response.status,
          error: failure.message
        });
        throw failure;
      }
      const reader = response.body?.getReader();
      if (!reader) {
        throw new Error("No response body");
      }
      const decoder = new TextDecoder();
      let buffer = "";
      let usage;
      let cacheUsage;
      let rawProviderUsage = null;
      const toolCalls = [];
      let fetchReasoning = "";
      let refusalText = "";
      const reasoningFieldsSeen = /* @__PURE__ */ new Set();
      let reportedCost;
      let streamFinishReason = null;
      while (true) {
        const { done, value } = await reader.read();
        buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = done ? "" : lines.pop() || "";
        if (done && lines.length > 0 && lines[lines.length - 1].trim() !== "") {
          logger3.debug("OpenRouter stream ended on a line with no newline; reading it", {
            context: "OpenRouterProvider.streamViaChatCompletions"
          });
        }
        for (const line of lines) {
          const data = sseDataPayload(line);
          if (data === null || data === "[DONE]") continue;
          let chunk;
          try {
            chunk = JSON.parse(data);
          } catch {
            continue;
          }
          const choice = chunk.choices?.[0];
          if (typeof choice?.finish_reason === "string" && choice.finish_reason) {
            streamFinishReason = choice.finish_reason;
          }
          if (choice?.delta?.content) {
            yield {
              content: choice.delta.content,
              done: false
            };
          }
          const failure = failureInAnswer(chunk, "OpenRouterProvider.streamViaChatCompletions");
          if (failure) {
            reader.cancel().catch(() => {
            });
            throw failure;
          }
          if (typeof choice?.delta?.reasoning === "string" && choice.delta.reasoning) reasoningFieldsSeen.add("reasoning");
          if (Array.isArray(choice?.delta?.reasoning_details) && choice.delta.reasoning_details.length > 0) {
            reasoningFieldsSeen.add("reasoning_details");
          }
          const deltaReasoning = reasoningDeltaText(choice?.delta);
          if (deltaReasoning) {
            fetchReasoning += deltaReasoning;
            yield { content: "", done: false, reasoningContent: fetchReasoning };
          }
          if (typeof choice?.delta?.refusal === "string" && choice.delta.refusal) {
            refusalText += choice.delta.refusal;
          }
          if (choice?.delta?.tool_calls) {
            for (const tc of choice.delta.tool_calls) {
              const idx = tc.index ?? 0;
              if (!toolCalls[idx]) {
                toolCalls[idx] = {
                  id: tc.id || "",
                  type: "function",
                  function: { name: "", arguments: "" }
                };
              }
              if (tc.id) toolCalls[idx].id = tc.id;
              if (tc.function?.name) toolCalls[idx].function.name += tc.function.name;
              if (tc.function?.arguments) toolCalls[idx].function.arguments += tc.function.arguments;
            }
          }
          if (chunk.usage) {
            if (typeof chunk.usage.cost === "number") reportedCost = chunk.usage.cost;
            ({ usage, cacheUsage } = readOpenRouterUsage(chunk.usage));
            rawProviderUsage = chunk.usage;
          }
        }
        if (done) break;
      }
      const finalToolCalls = withoutNamelessToolCalls(toolCalls.filter(Boolean), "streamViaChatCompletions");
      const finalFinishReason = finalToolCalls.length > 0 ? streamFinishReason === "stop" ? "tool_calls" : streamFinishReason : refusalText ? "refusal" : streamFinishReason;
      logger3.debug("OpenRouter stream finished", {
        context: "OpenRouterProvider.streamViaChatCompletions",
        finishReason: finalFinishReason,
        toolCallCount: finalToolCalls.length,
        reasoningChars: fetchReasoning.length,
        reasoningFields: [...reasoningFieldsSeen],
        hasUsage: !!usage,
        usage,
        cacheUsage,
        cost: reportedCost
      });
      const rawResponse = {
        choices: [{
          // snake_case is what the host's finish-reason reader looks for; the
          // camelCase key is kept for anything that already reads it.
          finish_reason: finalFinishReason,
          finishReason: finalFinishReason,
          delta: {
            toolCalls: finalToolCalls.length > 0 ? finalToolCalls : void 0,
            ...refusalText ? { refusal: refusalText } : {}
          }
        }],
        usage
      };
      yield {
        content: "",
        done: true,
        usage,
        attachmentResults,
        rawResponse,
        rawProviderUsage,
        ...cacheUsage ? { cacheUsage } : {},
        ...fetchReasoning ? { reasoningContent: fetchReasoning } : {}
      };
    } catch (error) {
      logger3.error("Error in streamViaChatCompletions", {
        context: "OpenRouterProvider.streamViaChatCompletions"
      }, error instanceof Error ? error : void 0);
      throw error;
    }
  }
  async validateApiKey(apiKey) {
    try {
      await listOpenRouterModels(apiKey, "keyCheck");
      return true;
    } catch (error) {
      logger3.error(
        "OpenRouter API key validation failed",
        { provider: "openrouter" },
        error instanceof Error ? error : void 0
      );
      return false;
    }
  }
  async getAvailableModels(apiKey) {
    try {
      const models = await listOpenRouterModels(apiKey);
      return models.map((m) => m.id);
    } catch (error) {
      logger3.error(
        "Failed to fetch OpenRouter models",
        { provider: "openrouter" },
        error instanceof Error ? error : void 0
      );
      return [];
    }
  }
};

// plugins/dist/qtap-plugin-openrouter/model-catalog.ts
var import_runtime4 = require("@quilltap/plugin-sdk/runtime");
var logger4 = (0, import_runtime4.createPluginLogger)("qtap-plugin-openrouter");
var OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models";
function positiveNumber(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : void 0;
}
function supportsImageInput(entry) {
  const inputs = entry.architecture?.input_modalities;
  if (Array.isArray(inputs) && inputs.length > 0) return inputs.includes("image");
  const modality = entry.architecture?.modality;
  if (typeof modality === "string" && modality.includes("->")) {
    return modality.split("->")[0].includes("image");
  }
  return void 0;
}
function emitsText(entry) {
  const outputs = entry.architecture?.output_modalities;
  if (Array.isArray(outputs) && outputs.length > 0) return outputs.includes("text");
  return void 0;
}
function mapOpenRouterEntry(entry) {
  const params = Array.isArray(entry.supported_parameters) ? entry.supported_parameters : void 0;
  return {
    id: entry.id,
    name: entry.name || entry.id,
    description: entry.description || void 0,
    contextWindow: positiveNumber(entry.context_length) ?? positiveNumber(entry.top_provider?.context_length),
    maxOutputTokens: positiveNumber(entry.top_provider?.max_completion_tokens),
    supportsImages: supportsImageInput(entry),
    supportsTools: params ? params.includes("tools") : void 0,
    supportsThinking: params ? params.includes("reasoning") || params.includes("include_reasoning") : void 0
  };
}
async function fetchOpenRouterModelCatalog(apiKey) {
  const headers = {
    "User-Agent": (0, import_runtime4.getQuilltapUserAgent)(),
    "X-Title": (0, import_runtime4.getQuilltapUserAgent)(),
    "HTTP-Referer": process.env.BASE_URL || "http://localhost:3000"
  };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const response = await fetch(OPENROUTER_MODELS_URL, { headers, signal: (0, import_runtime4.callSignal)("modelList") });
  if (!response.ok) {
    throw new Error(`OpenRouter model catalog request failed: HTTP ${response.status}`);
  }
  const payload = await response.json();
  if (!Array.isArray(payload.data)) {
    throw new Error("OpenRouter model catalog response had no data array");
  }
  const entries = payload.data.filter(
    (entry) => typeof entry?.id === "string" && emitsText(entry) !== false
  );
  logger4.debug("Fetched OpenRouter model catalog", {
    context: "fetchOpenRouterModelCatalog",
    total: payload.data.length,
    textModels: entries.length
  });
  return entries.map(mapOpenRouterEntry);
}

// plugins/dist/qtap-plugin-openrouter/embedding-provider.ts
var import_runtime5 = require("@quilltap/plugin-sdk/runtime");
function attributionHeaders() {
  const { "HTTP-Referer": referer, "X-Title": title } = openRouterHeaders("");
  return { "HTTP-Referer": referer, "X-Title": title };
}
function createOpenRouterEmbeddingProvider() {
  return (0, import_runtime5.createOpenAIStyleEmbeddingProvider)({
    providerName: "OpenRouter",
    pluginName: "qtap-plugin-openrouter",
    baseUrl: OPENROUTER_API_BASE,
    listModels: { path: "/embeddings/models", fallbackModelIds: [] },
    extraHeaders: attributionHeaders()
  });
}

// plugins/dist/qtap-plugin-openrouter/image-provider.ts
var import_runtime6 = require("@quilltap/plugin-sdk/runtime");
var logger5 = (0, import_runtime6.createPluginLogger)("qtap-plugin-openrouter");
var FALLBACK_IMAGE_MODELS = [
  "google/gemini-2.5-flash-preview-native-image",
  "google/gemini-3-pro-image-preview",
  "openai/gpt-5-image",
  "openai/gpt-5-image-mini"
];
function imageRequestModalities(outputModalities) {
  if (Array.isArray(outputModalities) && outputModalities.includes("image") && !outputModalities.includes("text")) {
    return ["image"];
  }
  return ["image", "text"];
}
var outputsByModel = /* @__PURE__ */ new Map();
var OpenRouterImageProvider = class {
  constructor() {
    this.provider = "OPENROUTER";
    this.supportedModels = [...FALLBACK_IMAGE_MODELS];
  }
  /** The image models OpenRouter lists, remembering each one's output types. */
  async listImageModels(apiKey) {
    const models = await listOpenRouterModels(apiKey, "modelList", { outputModalities: "image" });
    const imageModels = [];
    for (const model of models) {
      const outputModalities = model.architecture?.output_modalities;
      if (Array.isArray(outputModalities) && outputModalities.includes("image")) {
        imageModels.push({ id: model.id, outputs: outputModalities });
        outputsByModel.set(model.id, outputModalities);
      }
    }
    logger5.debug("Filtered OpenRouter model list for image output", {
      context: "OpenRouterImageProvider.listImageModels",
      listed: models.length,
      imageModels: imageModels.length,
      imageOnly: imageModels.filter((m) => !m.outputs.includes("text")).length
    });
    return imageModels;
  }
  async generateImage(params, apiKey) {
    if (!apiKey) {
      throw new Error("OpenRouter provider requires an API key");
    }
    const model = params.model ?? FALLBACK_IMAGE_MODELS[0];
    logger5.debug("Generating image via OpenRouter", {
      context: "OpenRouterImageProvider.generateImage",
      model,
      hasAspectRatio: !!params.aspectRatio,
      hasNegativePrompt: !!params.negativePrompt
    });
    let prompt = params.prompt;
    if (params.negativePrompt) {
      prompt += `

Avoid the following in the image: ${params.negativePrompt}`;
    }
    if (params.style) {
      prompt += `

Use a ${params.style} artistic style.`;
    }
    const known = outputsByModel.get(model);
    const modalities = imageRequestModalities(known);
    logger5.debug("Chose OpenRouter image request modalities", {
      context: "OpenRouterImageProvider.generateImage",
      model,
      modalities,
      outputsKnown: known !== void 0
    });
    const body = {
      model,
      messages: [
        { role: "user", content: prompt }
      ],
      modalities
    };
    const imageConfig = {};
    if (params.aspectRatio) {
      imageConfig.aspect_ratio = params.aspectRatio;
    }
    if (params.quality === "hd") {
      imageConfig.image_size = "4K";
    }
    if (Object.keys(imageConfig).length > 0) {
      body.image_config = imageConfig;
    }
    const post = (requestBody) => fetch(`${OPENROUTER_API_BASE}/chat/completions`, {
      method: "POST",
      headers: openRouterHeaders(apiKey),
      body: JSON.stringify(requestBody),
      signal: (0, import_runtime6.callSignal)("image")
    });
    try {
      let response = await post(body);
      if (!response.ok) {
        const failure2 = await failureOfResponse(response);
        const firstStatus = response.status;
        const mayBeImageOnly = known === void 0 && modalities.length === 2 && response.status >= 400 && response.status < 500 && response.status !== 401 && response.status !== 429 && !isRefusal(failure2);
        if (!mayBeImageOnly) {
          logger5.error("OpenRouter image generation API error", {
            context: "OpenRouterImageProvider.generateImage",
            status: response.status,
            error: failure2.message,
            model,
            modalities
          });
          throw failure2;
        }
        logger5.debug("Retrying OpenRouter image generation with image output only", {
          context: "OpenRouterImageProvider.generateImage",
          model,
          firstStatus,
          firstError: failure2.message
        });
        response = await post({ ...body, modalities: ["image"] });
        if (!response.ok) {
          const retryFailure = await failureOfResponse(response);
          logger5.error("OpenRouter image generation API error (image output only)", {
            context: "OpenRouterImageProvider.generateImage",
            status: response.status,
            error: retryFailure.message,
            model
          });
          throw isRefusal(retryFailure) ? retryFailure : failure2;
        }
        outputsByModel.set(model, ["image"]);
        logger5.debug("Remembered OpenRouter model as image-only", {
          context: "OpenRouterImageProvider.generateImage",
          model
        });
      }
      const data = await response.json();
      const failure = failureInAnswer(data, "OpenRouterImageProvider.generateImage");
      if (failure) throw failure;
      logger5.debug("OpenRouter image generation raw response structure", {
        context: "OpenRouterImageProvider.generateImage",
        model,
        choiceCount: data.choices?.length,
        hasImages: !!data.choices?.[0]?.message?.images,
        imageCount: data.choices?.[0]?.message?.images?.length,
        contentType: typeof data.choices?.[0]?.message?.content,
        contentIsArray: Array.isArray(data.choices?.[0]?.message?.content)
      });
      return await this.parseImageResponse(data);
    } catch (error) {
      logger5.error("Failed to generate image via OpenRouter", {
        context: "OpenRouterImageProvider.generateImage",
        model
      }, error instanceof Error ? error : void 0);
      throw error;
    }
  }
  /**
   * Parse the OpenRouter chat completion response to extract images.
   *
   * OpenRouter returns images in the message.images[] array:
   *   message.images: [{ type: "image_url", image_url: { url: "data:image/png;base64,..." } }]
   *
   * Also handles fallback formats:
   * - Images in content array (multipart content)
   * - Inline data format (Gemini native passthrough)
   */
  async parseImageResponse(data) {
    const images = [];
    let textContent = "";
    const choices = data.choices || [];
    for (const choice of choices) {
      const message = choice.message;
      if (!message) continue;
      if (Array.isArray(message.images)) {
        for (const img of message.images) {
          const url = img.image_url?.url || img.url;
          if (url) {
            this.extractImageFromUrl(url, images);
          }
        }
      }
      if (message.refusal) {
        textContent = message.refusal;
      }
      if (typeof message.content === "string" && message.content) {
        textContent = message.content;
      }
      if (Array.isArray(message.content)) {
        for (const part of message.content) {
          if (part.type === "image_url" && part.image_url?.url) {
            this.extractImageFromUrl(part.image_url.url, images);
          } else if (part.type === "text" && part.text) {
            textContent = part.text;
          }
          const inlineData = part.inline_data || part.inlineData;
          if (inlineData?.data) {
            images.push({
              data: inlineData.data,
              mimeType: inlineData.mimeType || inlineData.mime_type || "image/png"
            });
          }
        }
      }
    }
    if (images.length === 0) {
      logger5.error("No images in OpenRouter response", {
        context: "OpenRouterImageProvider.parseImageResponse",
        textContent: textContent.slice(0, 500),
        choiceCount: choices.length,
        messageKeys: choices[0]?.message ? Object.keys(choices[0].message) : []
      });
      if (textContent) {
        const summary = textContent.length > 200 ? textContent.slice(0, 200) + "..." : textContent;
        throw new import_runtime6.ModerationRejectionError(
          `Model declined to generate an image: ${summary}`,
          void 0,
          summary,
          "qtap-plugin-openrouter"
        );
      }
      throw new Error("No images returned from OpenRouter API");
    }
    for (const image of images) {
      if (!image.data && image.url) {
        const downloaded = await (0, import_runtime6.downloadImage)(image.url, { label: "OpenRouter" });
        image.data = downloaded.data;
        image.mimeType = downloaded.mimeType;
        delete image.url;
      }
    }
    logger5.debug("Successfully parsed image response", {
      context: "OpenRouterImageProvider.parseImageResponse",
      imageCount: images.length
    });
    return {
      images,
      raw: data
    };
  }
  /**
   * Extract image data from a URL (data URI or external URL)
   */
  extractImageFromUrl(url, images) {
    const dataUriMatch = url.match(/^data:(image\/[^;]+);base64,(.+)$/);
    if (dataUriMatch) {
      images.push({
        data: dataUriMatch[2],
        mimeType: dataUriMatch[1]
      });
    } else {
      images.push({ url, mimeType: "image/png" });
    }
  }
  async validateApiKey(apiKey) {
    try {
      await listOpenRouterModels(apiKey, "keyCheck");
      return true;
    } catch (error) {
      logger5.error("OpenRouter API key validation failed for image generation", {
        context: "OpenRouterImageProvider.validateApiKey"
      }, error instanceof Error ? error : void 0);
      return false;
    }
  }
  /**
   * Get available image generation models.
   * Dynamically discovers models via the OpenRouter models API, asked for
   * image-output models (image-only ones included, #639), by checking each
   * model's architecture.output_modalities for "image" support.
   * Returns the static list if no API key is provided; with a key, throws on
   * transport failure or an empty result so the caller can fall back to
   * `supportedModels` and label the list as built-in rather than live.
   */
  async getAvailableModels(apiKey) {
    if (!apiKey) {
      logger5.debug("No API key provided, returning fallback image models", {
        context: "OpenRouterImageProvider.getAvailableModels"
      });
      return [...FALLBACK_IMAGE_MODELS];
    }
    const imageModels = (await this.listImageModels(apiKey)).map((m) => m.id);
    if (imageModels.length === 0) {
      throw new Error("OpenRouter listed no image-output models for this API key");
    }
    logger5.info("Discovered image generation models from OpenRouter API", {
      context: "OpenRouterImageProvider.getAvailableModels",
      count: imageModels.length,
      models: imageModels.slice(0, 10)
    });
    return imageModels;
  }
};

// plugins/dist/qtap-plugin-openrouter/index.ts
var logger6 = (0, import_runtime7.createPluginLogger)("qtap-plugin-openrouter");
var metadata = {
  providerName: "OPENROUTER",
  displayName: "OpenRouter",
  description: "OpenRouter provides access to 100+ models including GPT-4, Claude, Gemini, Llama and more with unified pricing",
  abbreviation: "ORT"
};
var config = {
  requiresApiKey: true,
  requiresBaseUrl: false,
  apiKeyLabel: "OpenRouter API Key"
};
var capabilities = {
  webSearch: true,
  toolUse: false
};
var attachmentSupport = {
  supportsAttachments: true,
  supportedMimeTypes: SUPPORTED_IMAGE_MIME_TYPES,
  description: "Images (JPEG, PNG, GIF, WebP) \u2014 requires a vision-capable routed model",
  notes: 'OpenRouter proxies to 100+ models with varying capabilities. The plugin forwards images for any model and lets the host decide: attachments only reach a profile whose "Supports image attachments" flag is set, and the describe-fallback substitutes text otherwise.'
};
var messageFormat = {
  supportsNameField: false,
  supportedRoles: []
};
var cheapModels = {
  defaultModel: "openai/gpt-4o-mini",
  recommendedModels: [
    "openai/gpt-4o-mini",
    "anthropic/claude-3-haiku",
    "google/gemini-2.0-flash",
    "mistralai/mistral-7b-instruct"
  ]
};
var optionsSchema = {
  groups: [
    {
      title: "OpenRouter Options",
      fields: [
        {
          key: "enableZDR",
          label: "Enable Zero Data Retention (ZDR)",
          helpText: "Providers will not store or log your prompts and responses.",
          type: "boolean",
          default: false
        },
        {
          key: "useCustomModel",
          label: "Use Custom Model ID",
          helpText: "Enter an arbitrary model ID not in the fetched list.",
          type: "boolean",
          default: false,
          affects: "modelInput"
        },
        {
          key: "fallbackModels",
          label: "Fallback Models (max 2)",
          type: "multi-enum",
          multiEnumSource: "fetchedModels",
          max: 2,
          default: []
        }
      ]
    },
    {
      title: "Prompt Caching",
      helpText: "OpenAI, Gemini, DeepSeek, Grok, Moonshot and their kin cache repeated context on their own, and Quilltap keeps each character on the same upstream so the shelf stays warm. Claude wants asking: switch this on and OpenRouter places the cache checkpoint itself, advancing it as the conversation grows, so a long-running chat re-reads its history at a tenth the price. The ledger's honest caveat: writing the cache costs a premium over plain input (1.25x for the five-minute shelf, 2x for the hour), so the savings arrive from the second turn onward. Pinning a provider order in the profile also switches off OpenRouter's cache-keeping stickiness.",
      fields: [
        {
          key: "enablePromptCaching",
          label: "Enable Prompt Caching",
          type: "boolean",
          default: false,
          helpText: "Applies to Anthropic (Claude) models; other models ignore it and carry on with their own automatic caching."
        },
        {
          key: "cacheTTL",
          label: "Cache Duration",
          type: "enum",
          default: "5m",
          enumValues: [
            { value: "5m", label: "5 minutes (1.25x write cost)" },
            { value: "1h", label: "1 hour (2x write cost)" }
          ],
          showIf: { field: "enablePromptCaching", equals: true }
        }
      ]
    }
  ]
};
var plugin = (0, import_runtime7.defineProvider)({
  pluginName: "qtap-plugin-openrouter",
  metadata,
  config,
  icon: {
    viewBox: "0 0 24 24",
    paths: [
      { d: "M12 2L2 12l10 10 10-10L12 2zm0 3.5L19.5 12 12 19.5 4.5 12 12 5.5z", fill: "currentColor", fillRule: "evenodd" }
    ]
  },
  provider: () => new OpenRouterProvider(),
  text: {
    capabilities,
    attachmentSupport,
    messageFormat,
    charsPerToken: 3.5,
    cheapModels,
    defaultContextWindow: 128e3,
    /**
     * Connection-profile options schema rendered by the host's profile editor.
     */
    getProviderOptionsSchema: () => optionsSchema,
    /**
     * Live, detailed text-model catalog (context, output cap, tools, images,
     * reasoning) as OpenRouter serves it. Throws on failure; the host caches.
     */
    getModelCatalog: async (apiKey, _baseUrl) => {
      logger6.debug("Fetching OpenRouter model catalog", { context: "plugin.getModelCatalog" });
      const catalog = await fetchOpenRouterModelCatalog(apiKey);
      logger6.debug("OpenRouter model catalog ready", {
        context: "plugin.getModelCatalog",
        count: catalog.length
      });
      return catalog;
    },
    /**
     * Static information about popular OpenRouter models.
     */
    getModelInfo: () => {
      return [
        {
          id: "openai/gpt-4-turbo",
          name: "OpenAI GPT-4 Turbo",
          contextWindow: 128e3,
          maxOutputTokens: 4096,
          supportsImages: true,
          supportsTools: true
        },
        {
          id: "anthropic/claude-3-opus",
          name: "Anthropic Claude 3 Opus",
          contextWindow: 2e5,
          maxOutputTokens: 4096,
          supportsImages: true,
          supportsTools: true
        },
        {
          id: "anthropic/claude-3-sonnet",
          name: "Anthropic Claude 3 Sonnet",
          contextWindow: 2e5,
          maxOutputTokens: 4096,
          supportsImages: true,
          supportsTools: true
        },
        {
          id: "google/gemini-pro-1.5",
          name: "Google Gemini 1.5 Pro",
          contextWindow: 1e6,
          maxOutputTokens: 8192,
          supportsImages: true,
          supportsTools: true
        },
        {
          id: "meta-llama/llama-2-70b-chat",
          name: "Meta Llama 2 70B Chat",
          contextWindow: 4096,
          maxOutputTokens: 2048,
          supportsImages: false,
          supportsTools: false
        },
        {
          id: "mistralai/mistral-7b-instruct",
          name: "Mistral 7B Instruct",
          contextWindow: 8192,
          maxOutputTokens: 4096,
          supportsImages: false,
          supportsTools: false
        }
      ];
    },
    /**
     * OpenRouter uses the OpenAI tool format. It routes to any model, so every
     * XML form a model might write a tool call in is read.
     */
    tools: { format: "openai" }
  },
  image: {
    createProvider: () => new OpenRouterImageProvider(),
    /**
     * Static information about popular OpenRouter image generation models.
     */
    getModels: () => {
      const aspectOrientation = {
        strategy: "aspectRatio",
        portrait: { aspectRatio: "3:4" },
        landscape: { aspectRatio: "16:9" },
        square: { aspectRatio: "1:1" }
      };
      return [
        {
          id: "google/gemini-2.0-flash-exp:free",
          name: "Gemini 2.0 Flash Experimental (Free)",
          supportedAspectRatios: ["1:1", "3:4", "4:3", "9:16", "16:9"],
          orientationSupport: aspectOrientation,
          description: "Free experimental Gemini 2.0 model with image generation capabilities"
        },
        {
          id: "google/gemini-2.5-flash-preview-05-20",
          name: "Gemini 2.5 Flash Preview",
          supportedAspectRatios: ["1:1", "3:4", "4:3", "9:16", "16:9"],
          orientationSupport: aspectOrientation,
          description: "Fast preview model with state-of-the-art image generation"
        },
        {
          id: "google/gemini-2.5-flash-preview-native-image",
          name: "Gemini 2.5 Flash Native Image",
          supportedAspectRatios: ["1:1", "3:4", "4:3", "9:16", "16:9"],
          orientationSupport: aspectOrientation,
          description: "Native image generation variant of Gemini 2.5 Flash"
        },
        {
          id: "google/gemini-3-pro-image-preview",
          name: "Nano Banana Pro (Gemini 3 Pro Image)",
          supportedAspectRatios: ["1:1", "3:4", "4:3", "9:16", "16:9", "21:9"],
          orientationSupport: aspectOrientation,
          description: "Advanced image generation with fine-grained creative controls, 2K/4K output support"
        }
      ];
    }
  },
  embedding: {
    createProvider: () => createOpenRouterEmbeddingProvider(),
    /**
     * Static information about popular OpenRouter embedding models.
     */
    getModels: () => {
      return [
        {
          id: "openai/text-embedding-3-small",
          name: "OpenAI Text Embedding 3 Small",
          dimensions: 1536,
          description: "OpenAI small embedding model, efficient for most use cases"
        },
        {
          id: "openai/text-embedding-3-large",
          name: "OpenAI Text Embedding 3 Large",
          dimensions: 3072,
          description: "OpenAI large embedding model for highest quality"
        },
        {
          id: "openai/text-embedding-ada-002",
          name: "OpenAI Ada 002",
          dimensions: 1536,
          description: "OpenAI legacy embedding model"
        },
        {
          id: "cohere/embed-english-v3.0",
          name: "Cohere Embed English v3",
          dimensions: 1024,
          description: "Cohere English embedding model"
        },
        {
          id: "cohere/embed-multilingual-v3.0",
          name: "Cohere Embed Multilingual v3",
          dimensions: 1024,
          description: "Cohere multilingual embedding model"
        },
        {
          id: "voyage/voyage-large-2",
          name: "Voyage Large 2",
          dimensions: 1536,
          description: "Voyage AI large embedding model"
        },
        {
          id: "voyage/voyage-code-2",
          name: "Voyage Code 2",
          dimensions: 1536,
          description: "Voyage AI embedding model optimized for code"
        }
      ];
    }
  }
});
var qtap_plugin_openrouter_default = plugin;
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  plugin
});
