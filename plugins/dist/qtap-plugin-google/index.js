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

// plugins/dist/qtap-plugin-google/index.ts
var qtap_plugin_google_exports = {};
__export(qtap_plugin_google_exports, {
  default: () => qtap_plugin_google_default,
  plugin: () => plugin
});
module.exports = __toCommonJS(qtap_plugin_google_exports);
var import_runtime6 = require("@quilltap/plugin-sdk/runtime");

// plugins/dist/qtap-plugin-google/provider.ts
var import_runtime3 = require("@quilltap/plugin-sdk/runtime");

// plugins/dist/qtap-plugin-google/gemini-api.ts
var import_runtime = require("@quilltap/plugin-sdk/runtime");

// plugins/dist/qtap-plugin-google/gemini-response.ts
var GeminiApiError = class extends Error {
  constructor(message, status) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
};
var GeminiResponse = class {
  firstParts() {
    return this.candidates?.[0]?.content?.parts;
  }
  /** The first candidate's text parts, thought parts left out; `undefined` when it has none. */
  get text() {
    const parts = this.firstParts();
    if (parts?.length === 0) return void 0;
    let text = "";
    let anyText = false;
    for (const part of parts ?? []) {
      if (typeof part.text === "string") {
        if (typeof part.thought === "boolean" && part.thought) continue;
        anyText = true;
        text += part.text;
      }
    }
    return anyText ? text : void 0;
  }
  /** The first candidate's function calls; `undefined` when it has none. */
  get functionCalls() {
    const parts = this.firstParts();
    if (parts?.length === 0) return void 0;
    const calls = parts?.filter((part) => part.functionCall).map((part) => part.functionCall).filter((call) => call !== void 0);
    return calls?.length === 0 ? void 0 : calls;
  }
};

// plugins/dist/qtap-plugin-google/gemini-continuation.ts
var CONTINUATION = "CONTINUATION";
var MAX_STREAM_RECONNECTS_WITHOUT_PROGRESS = 3;
function isResumableFinishReason(finishReason) {
  return finishReason === void 0 || finishReason === CONTINUATION;
}
function continuationTokenOf(response) {
  const candidate = response?.candidates?.[0];
  if (!candidate?.continuationToken) return void 0;
  return isResumableFinishReason(candidate.finishReason) ? candidate.continuationToken : void 0;
}
function mergeModalityTokenCounts(previous, current) {
  const counts = /* @__PURE__ */ new Map();
  const order = [];
  for (const item of [...previous, ...current]) {
    const modality = item.modality;
    if (!counts.has(modality)) {
      counts.set(modality, 0);
      order.push(modality);
    }
    counts.set(modality, (counts.get(modality) ?? 0) + (item.tokenCount ?? 0));
  }
  return order.map((modality) => ({ modality, tokenCount: counts.get(modality) ?? 0 }));
}
function mergeSafetyRatings(previous, current) {
  const byCategory = /* @__PURE__ */ new Map();
  const order = [];
  for (const rating of [...previous, ...current]) {
    const category = rating.category;
    if (!byCategory.has(category)) order.push(category);
    byCategory.set(category, rating);
  }
  return order.map((category) => byCategory.get(category));
}
function isMergeableObject(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  if (value instanceof GeminiResponse) return true;
  const proto = Object.getPrototypeOf(value);
  return proto === null || Object.getPrototypeOf(proto) === null;
}
function isModalityTokenCountArray(fieldName, list) {
  if (fieldName.endsWith("TokensDetails")) return true;
  return list.length > 0 && typeof list[0] === "object" && list[0] !== null && "modality" in list[0];
}
function mergeCandidates(previous, current) {
  if (previous.length === 0) return current;
  if (current.length === 0) return previous.map((candidate) => mergeResponseObjects(candidate, {}, true, false));
  const merged = [];
  const shared = Math.min(previous.length, current.length);
  for (let i = 0; i < shared; i++) merged.push(mergeResponseObjects(previous[i], current[i], true, false));
  if (previous.length > shared) merged.push(...previous.slice(shared));
  if (current.length > shared) merged.push(...current.slice(shared));
  return merged;
}
function mergeUsageMetadata(previous, current) {
  if (!current) return previous;
  if (!previous) return current;
  return mergeResponseObjects(previous, current, false, true);
}
function shiftGroundingSupports(previous, current) {
  const grounding = current.groundingMetadata;
  const supports = grounding?.groundingSupports;
  if (!Array.isArray(supports) || supports.length === 0) return current;
  const partOffset = Array.isArray(previous.content?.parts) ? previous.content.parts.length : 0;
  const chunkOffset = Array.isArray(previous.groundingMetadata?.groundingChunks) ? previous.groundingMetadata.groundingChunks.length : 0;
  if (partOffset === 0 && chunkOffset === 0) return current;
  const shifted = supports.map((support) => {
    if (!support || typeof support !== "object") return support;
    const next = { ...support };
    const indices = support.groundingChunkIndices;
    if (chunkOffset > 0 && Array.isArray(indices) && indices.length > 0) {
      next.groundingChunkIndices = indices.map((index) => index + chunkOffset);
    }
    const segment = support.segment;
    if (partOffset > 0 && segment && typeof segment === "object") {
      next.segment = { ...segment, partIndex: (segment.partIndex ?? 0) + partOffset };
    }
    return next;
  });
  return { ...current, groundingMetadata: { ...grounding, groundingSupports: shifted } };
}
function mergeResponseObjects(previous, current, isCandidate, isUsageMetadata) {
  if (isCandidate) current = shiftGroundingSupports(previous, current);
  const merged = {};
  const keys = /* @__PURE__ */ new Set([...Object.keys(previous), ...Object.keys(current)]);
  for (const fieldName of keys) {
    const before = previous[fieldName];
    const after = current[fieldName];
    if (isCandidate && (fieldName === "continuationToken" || fieldName === "finishReason" || fieldName === "finishMessage")) {
      if (after !== void 0) merged[fieldName] = after;
      continue;
    }
    if (!isCandidate && !isUsageMetadata && fieldName === "candidates" && Array.isArray(before)) {
      merged[fieldName] = mergeCandidates(before, Array.isArray(after) ? after : []);
      continue;
    }
    if (fieldName === "usageMetadata") {
      const usage = mergeUsageMetadata(before, after);
      if (usage !== void 0) merged[fieldName] = usage;
      continue;
    }
    if (after === void 0 || after === null) {
      if (before !== void 0) merged[fieldName] = before;
    } else if (before === void 0 || before === null) {
      merged[fieldName] = after;
    } else if (typeof before === "number" && typeof after === "number" && (isUsageMetadata || fieldName === "tokenCount" || fieldName.endsWith("TokenCount") || fieldName.endsWith("Count") || fieldName.endsWith("Sum"))) {
      merged[fieldName] = before + after;
    } else if (Array.isArray(before) && Array.isArray(after)) {
      if (isModalityTokenCountArray(fieldName, before) || isModalityTokenCountArray(fieldName, after)) {
        merged[fieldName] = mergeModalityTokenCounts(before, after);
      } else if (fieldName === "safetyRatings") {
        merged[fieldName] = mergeSafetyRatings(before, after);
      } else {
        merged[fieldName] = [...before, ...after];
      }
    } else if (isMergeableObject(before) && isMergeableObject(after)) {
      merged[fieldName] = mergeResponseObjects(before, after, false, fieldName === "usageMetadata" || isUsageMetadata);
    } else {
      merged[fieldName] = after;
    }
  }
  return merged;
}
function mergeContinuationResponses(responses) {
  if (responses.length === 0) return new GeminiResponse();
  if (responses.length === 1) return responses[0];
  let merged = responses[0];
  for (let i = 1; i < responses.length; i++) merged = mergeResponseObjects(merged, responses[i], false, false);
  return Object.assign(new GeminiResponse(), merged);
}
function newHop(startToken) {
  return { startToken, hasPromptFeedback: false, hasYieldedContent: false, receivedAnyChunk: false };
}
function isAborted(error) {
  const name = typeof error === "object" && error !== null ? error.name : void 0;
  return name === "AbortError" || name === "TimeoutError";
}
var StreamContinuation = class {
  constructor() {
    this.hop = newHop(void 0);
    this.reconnectsWithoutProgress = 0;
  }
  /** Start a hop; returns the token to request it with (none for the first). */
  startHop() {
    this.hop = newHop(this.resumeToken);
    return this.resumeToken;
  }
  /**
   * Note one chunk and return the chunk to yield: its usage is the earlier
   * hops' plus this hop's latest, and a finish reason the stream will resume
   * past is cleared.
   */
  observe(chunk) {
    const hop = this.hop;
    hop.receivedAnyChunk = true;
    if (chunk.promptFeedback !== void 0 && chunk.promptFeedback !== null) {
      hop.hasPromptFeedback = true;
    }
    if (chunk.usageMetadata) {
      if (this.accumulatedUsage) {
        const merged = mergeUsageMetadata(this.accumulatedUsage, chunk.usageMetadata);
        chunk = Object.assign(new GeminiResponse(), chunk, { usageMetadata: merged });
        hop.usage = merged;
      } else {
        hop.usage = chunk.usageMetadata;
      }
    }
    const candidate = chunk.candidates?.[0];
    if (candidate) {
      if (candidate.content?.parts && candidate.content.parts.length > 0) {
        hop.hasYieldedContent = true;
      }
      if (candidate.finishReason !== void 0) {
        hop.finishReason = candidate.finishReason;
      }
      if (candidate.continuationToken) {
        hop.token = candidate.continuationToken;
      } else if (candidate.finishReason !== void 0 && !isResumableFinishReason(candidate.finishReason)) {
        hop.token = void 0;
      }
      if (candidate.finishReason !== void 0 && this.canResume(hop.token, candidate.finishReason, false)) {
        candidate.finishReason = void 0;
      }
    }
    return chunk;
  }
  /**
   * End the hop (`hopError` wraps what it threw, if anything). Returns
   * whether to open another; throws the hop's error when the call ends on it,
   * or the latest failure since the stream last made progress when it gives
   * up without a finish reason.
   */
  endHop(hopError) {
    const hop = this.hop;
    if (hop.usage) this.accumulatedUsage = hop.usage;
    if (hopError && (isAborted(hopError.error) || hopError.error instanceof GeminiApiError && !hop.receivedAnyChunk)) {
      throw hopError.error;
    }
    const madeProgress = hop.hasYieldedContent || Boolean(hop.token) && hop.token !== hop.startToken;
    if (hopError) {
      this.lastError = hopError;
    } else if (madeProgress) {
      this.lastError = void 0;
    }
    [this.resumeToken, this.reconnectsWithoutProgress] = this.nextResumeToken();
    if (this.canResume(this.resumeToken, hop.finishReason, hop.hasPromptFeedback)) {
      return true;
    }
    if (hopError) throw hopError.error;
    const gaveUp = hop.finishReason === void 0 && !hop.hasPromptFeedback;
    if (gaveUp && this.lastError) throw this.lastError.error;
    return false;
  }
  canResume(token, finishReason, hasPromptFeedback) {
    return !hasPromptFeedback && Boolean(token) && isResumableFinishReason(finishReason);
  }
  /** `[token to resume from, or undefined to stop; the reconnect count]`. */
  nextResumeToken() {
    const hop = this.hop;
    const reconnects = this.reconnectsWithoutProgress;
    if (hop.finishReason !== void 0 || hop.hasPromptFeedback) {
      if (hop.finishReason === CONTINUATION && !hop.hasPromptFeedback && hop.token && hop.token !== hop.startToken) {
        return [hop.token, 0];
      }
      return [void 0, 0];
    }
    if (hop.token && hop.token !== hop.startToken) return [hop.token, 0];
    if (hop.hasYieldedContent || reconnects >= MAX_STREAM_RECONNECTS_WITHOUT_PROGRESS) return [void 0, reconnects];
    return [hop.startToken, reconnects + 1];
  }
};

// plugins/dist/qtap-plugin-google/gemini-api.ts
var GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta";
function field(value, key) {
  return typeof value === "object" && value !== null ? value[key] : void 0;
}
function copyFields(from, keys, to = {}) {
  for (const key of keys) {
    const value = field(from, key);
    if (value != null) to[key] = value;
  }
  return to;
}
function candidateFromWire(wire) {
  const candidate = {};
  copyFields(wire, ["content"], candidate);
  const citationMetadata = field(wire, "citationMetadata");
  if (citationMetadata != null) {
    const citations = field(citationMetadata, "citationSources");
    candidate.citationMetadata = citations != null ? { citations } : {};
  }
  copyFields(
    wire,
    ["tokenCount", "finishReason", "finishMessage", "groundingMetadata", "avgLogprobs", "index", "logprobsResult", "safetyRatings", "urlContextMetadata", "continuationToken"],
    candidate
  );
  return candidate;
}
function responseFromWire(wire) {
  const shaped = {};
  copyFields(wire, ["sdkHttpResponse"], shaped);
  const candidates = field(wire, "candidates");
  if (candidates != null) {
    shaped.candidates = Array.isArray(candidates) ? candidates.map(candidateFromWire) : candidates;
  }
  copyFields(wire, ["modelVersion", "promptFeedback", "responseId", "usageMetadata", "modelStatus"], shaped);
  return Object.assign(new GeminiResponse(), shaped);
}
function headerRecord(response) {
  const headers = {};
  for (const [name, value] of response.headers.entries()) headers[name] = value;
  return headers;
}
var SCHEMA_TYPES = ["TYPE_UNSPECIFIED", "STRING", "NUMBER", "INTEGER", "BOOLEAN", "ARRAY", "OBJECT", "NULL"];
function schemaType(name) {
  const upper = name.toUpperCase();
  return SCHEMA_TYPES.includes(upper) ? upper : "TYPE_UNSPECIFIED";
}
function toGeminiSchema(input) {
  let schema = input;
  const out = {};
  if (schema.type && schema.anyOf) {
    throw new Error("type and anyOf cannot be both populated.");
  }
  const anyOf = schema.anyOf;
  if (anyOf != null && anyOf.length == 2) {
    if (anyOf[0].type === "null") {
      out.nullable = true;
      schema = anyOf[1];
    } else if (anyOf[1].type === "null") {
      out.nullable = true;
      schema = anyOf[0];
    }
  }
  if (schema.type instanceof Array) {
    const types = schema.type;
    if (types.includes("null")) out.nullable = true;
    const nonNull = types.filter((type) => type !== "null");
    if (nonNull.length === 1) {
      out.type = schemaType(nonNull[0]);
    } else {
      out.anyOf = nonNull.map((type) => ({ type: schemaType(type) }));
    }
  }
  for (const [name, value] of Object.entries(schema)) {
    if (value == null) continue;
    if (name === "type") {
      if (value === "null") {
        throw new Error("type: null can not be the only possible type for the field.");
      }
      if (value instanceof Array) continue;
      out.type = schemaType(value);
    } else if (name === "items") {
      out.items = toGeminiSchema(value);
    } else if (name === "anyOf") {
      const branches = [];
      for (const branch of value) {
        if (branch.type == "null") {
          out.nullable = true;
          continue;
        }
        branches.push(toGeminiSchema(branch));
      }
      out.anyOf = branches;
    } else if (name === "properties") {
      const properties = {};
      for (const [key, property] of Object.entries(value)) properties[key] = toGeminiSchema(property);
      out.properties = properties;
    } else if (name !== "additionalProperties") {
      out[name] = value;
    }
  }
  return out;
}
function partToWire(part) {
  const wire = {};
  const functionCall = part.functionCall;
  if (functionCall != null) wire.functionCall = copyFields(functionCall, ["args", "id", "name"]);
  copyFields(part, ["functionResponse", "inlineData", "text", "thought", "thoughtSignature"], wire);
  return wire;
}
function contentToWire(content) {
  const wire = {};
  if (content.parts != null) wire.parts = Array.isArray(content.parts) ? content.parts.map(partToWire) : content.parts;
  if (content.role != null) wire.role = content.role;
  return wire;
}
function toolToWire(tool) {
  const wire = {};
  if (tool.functionDeclarations != null) {
    wire.functionDeclarations = tool.functionDeclarations.map(
      (declaration) => declaration.parameters ? { ...declaration, parameters: toGeminiSchema(declaration.parameters) } : declaration
    );
  }
  if (tool.googleSearch != null) wire.googleSearch = {};
  return wire;
}
function modelPath(model) {
  if (!model || typeof model !== "string") {
    throw new Error("model is required and must be a string");
  }
  if (model.includes("..") || model.includes("?") || model.includes("&")) {
    throw new Error("invalid model parameter");
  }
  return model.startsWith("models/") || model.startsWith("tunedModels/") ? model : `models/${model}`;
}
function buildGenerateContentRequest(model, contents, config2, continuationToken) {
  const path = modelPath(model);
  if (!Array.isArray(contents) || contents.length === 0) {
    throw new Error("contents are required");
  }
  const body = { contents: contents.map(contentToWire) };
  if (config2.systemInstruction != null) {
    body.systemInstruction = contentToWire({ role: "user", parts: [{ text: config2.systemInstruction }] });
  }
  body.safetySettings = config2.safetySettings.map((setting) => copyFields(setting, ["category", "threshold"]));
  if (config2.tools != null) body.tools = config2.tools.map(toolToWire);
  if (continuationToken != null) body.continuationToken = continuationToken;
  body.generationConfig = copyFields(config2, ["temperature", "topP", "maxOutputTokens", "stopSequences", "thinkingConfig"]);
  return { path, body };
}
function requestHeaders(apiKey, timeoutMs) {
  return {
    "Content-Type": "application/json",
    "User-Agent": (0, import_runtime.getQuilltapUserAgent)(),
    ...timeoutMs && timeoutMs > 0 ? { "X-Server-Timeout": String(Math.ceil(timeoutMs / 1e3)) } : {},
    "x-goog-api-key": apiKey
  };
}
async function throwIfNotOk(response) {
  if (response.ok) return;
  const status = response.status;
  const errorBody = response.headers.get("content-type")?.includes("application/json") ? await response.json() : { error: { message: await response.text(), code: response.status, status: response.statusText } };
  const message = JSON.stringify(errorBody);
  if (status >= 400 && status < 600) {
    throw new GeminiApiError(message, status);
  }
  throw new Error(message);
}
function throwIfErrorEvent(data) {
  let parsed;
  try {
    parsed = JSON.parse(data);
  } catch {
    return;
  }
  const error = field(parsed, "error");
  if (typeof error !== "object" || error === null) return;
  const code = error.code;
  if (typeof code === "number" && code >= 400 && code < 600) {
    throw new GeminiApiError(`got status: ${error.status}. ${JSON.stringify(parsed)}`, code);
  }
}
async function sendRequest(call, method, continuationToken) {
  const { path, body } = buildGenerateContentRequest(call.model, call.contents, call.config, continuationToken);
  const url = method === "generateContent" ? `${GEMINI_API_BASE}/${path}:generateContent` : `${GEMINI_API_BASE}/${path}:streamGenerateContent?alt=sse`;
  const signal = call.makeSignal?.();
  const response = await fetch(url, {
    method: "POST",
    headers: requestHeaders(call.apiKey, call.timeoutMs),
    body: JSON.stringify(body),
    signal
  });
  await throwIfNotOk(response);
  return response;
}
async function generateContent(call) {
  const responses = [];
  let continuationToken;
  while (responses.length === 0 || continuationToken) {
    const response = await sendRequest(call, "generateContent", continuationToken);
    const json = await response.json();
    json.sdkHttpResponse = { headers: headerRecord(response) };
    const answer = responseFromWire(json);
    responses.push(answer);
    continuationToken = continuationTokenOf(answer);
  }
  return mergeContinuationResponses(responses);
}
async function streamGenerateContent(call) {
  const state = new StreamContinuation();
  state.startHop();
  const first = readGenerateContentStream(await sendRequest(call, "streamGenerateContent"));
  return (async function* () {
    let openHop = async () => first;
    for (; ; ) {
      let hopError;
      try {
        for await (const chunk of await openHop()) {
          yield state.observe(chunk);
        }
      } catch (error) {
        hopError = { error };
      }
      if (!state.endHop(hopError)) return;
      const token = state.startHop();
      openHop = async () => readGenerateContentStream(await sendRequest(call, "streamGenerateContent", token));
    }
  })();
}
async function* readGenerateContentStream(response) {
  const headers = headerRecord(response);
  try {
    for await (const event of (0, import_runtime.readServerSentEvents)(response.body)) {
      throwIfErrorEvent(event.data);
      const chunk = responseFromWire(JSON.parse(event.data));
      chunk.sdkHttpResponse = { headers: { ...headers } };
      yield chunk;
    }
  } catch (error) {
    if (error?.code === import_runtime.SSE_INCOMPLETE_EVENT) {
      throw new Error("Incomplete JSON segment at the end");
    }
    throw error;
  }
}
async function fetchModelsPage(apiKey, call, pageToken) {
  const url = new URL(`${GEMINI_API_BASE}/models`);
  if (pageToken != null) url.searchParams.append("pageToken", pageToken);
  const response = await fetch(url.toString(), {
    method: "GET",
    headers: requestHeaders(apiKey, (0, import_runtime.callBudgetMs)(call)),
    signal: (0, import_runtime.callSignal)(call)
  });
  await throwIfNotOk(response);
  const json = await response.json();
  let models = [];
  for (const key of ["models", "tunedModels", "publisherModels"]) {
    if (typeof json === "object" && json !== null && key in json) {
      models = json[key];
      break;
    }
  }
  const page = {
    models: Array.isArray(models) ? models.map((model) => {
      const listed = {};
      const name = field(model, "name");
      if (name != null) listed.name = name;
      const actions = field(model, "supportedGenerationMethods");
      if (actions != null) listed.supportedActions = actions;
      return listed;
    }) : models
  };
  const next = field(json, "nextPageToken");
  if (next != null) page.nextPageToken = next;
  return page;
}
async function checkKeyWithModelList(apiKey) {
  await fetchModelsPage(apiKey, "keyCheck");
}
async function* listModels(apiKey) {
  let page = await fetchModelsPage(apiKey, "modelList");
  let index = 0;
  for (; ; ) {
    if (index >= page.models.length) {
      if (page.nextPageToken === void 0) return;
      page = await fetchModelsPage(apiKey, "modelList", page.nextPageToken);
      index = 0;
    }
    yield page.models[index++];
  }
}

// plugins/dist/qtap-plugin-google/schema-shape.ts
var import_runtime2 = require("@quilltap/plugin-sdk/runtime");
var logger = (0, import_runtime2.createPluginLogger)("qtap-plugin-google");
var FORMATS = {
  string: ["enum", "date-time"],
  integer: ["int32", "int64"],
  number: ["float", "double"]
};
var BESIDE_UNION = ["title", "description", "nullable", "anyOf"];
function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isNullType(type) {
  return typeof type === "string" && type.toLowerCase() === "null";
}
function typesOf(values) {
  const types = values.map((value) => {
    if (Array.isArray(value)) return "array";
    return typeof value === "number" && Number.isInteger(value) ? "integer" : typeof value;
  });
  return [...new Set(types)];
}
function resolveValues(schema) {
  const { const: only, enum: listed, ...shape } = schema;
  const values = only !== void 0 ? [only] : listed;
  if (!Array.isArray(values) || values.length === 0) return shape;
  const stated = values.filter((value) => value !== null);
  if (stated.length === 0) return { ...shape, type: "null" };
  const types = typesOf(stated);
  if (shape.type !== void 0) return { ...shape, type: commonType(shape.type, types), enum: stated };
  return {
    ...shape,
    ...stated.length < values.length ? { nullable: true } : {},
    type: types.length === 1 ? types[0] : types,
    enum: stated
  };
}
function bothSchemas(first, second) {
  return isObject(first) && isObject(second) ? { allOf: [first, second] } : first;
}
function commonType(first, second) {
  const wanted = [first].flat();
  const allowed = [second].flat().map((type) => String(type).toLowerCase());
  const common = wanted.flatMap((type) => {
    const name = String(type).toLowerCase();
    if (allowed.includes(name) || name === "integer" && allowed.includes("number")) return [type];
    return name === "number" && allowed.includes("integer") ? ["integer"] : [];
  });
  if (common.length === 0) return first;
  return common.length === 1 ? common[0] : common;
}
function mergeShapes(first, second) {
  const merged = { ...second, ...first };
  if (first.type !== void 0 && second.type !== void 0) {
    merged.type = commonType(first.type, second.type);
  }
  if (isObject(first.properties) && isObject(second.properties)) {
    const own = first.properties;
    const other = second.properties;
    merged.properties = {
      ...other,
      ...Object.fromEntries(
        Object.entries(own).map(([name, schema]) => [
          name,
          Object.hasOwn(other, name) ? bothSchemas(schema, other[name]) : schema
        ])
      )
    };
  }
  if (first.items !== void 0 && second.items !== void 0) {
    merged.items = bothSchemas(first.items, second.items);
  }
  if (Array.isArray(first.required) && Array.isArray(second.required)) {
    merged.required = [.../* @__PURE__ */ new Set([...first.required, ...second.required])];
  }
  if (Array.isArray(first.enum) && Array.isArray(second.enum)) {
    const common = first.enum.filter((value) => second.enum.includes(value));
    merged.enum = common.length > 0 ? common : first.enum;
  }
  if (first.anyOf && second.anyOf) {
    logger.debug("Tool schema combines two unions; only the first is sent to Gemini", {
      context: "schema-shape.mergeShapes",
      kept: first.anyOf.length,
      dropped: second.anyOf.length
    });
  }
  return moveShapeIntoUnion(merged);
}
function moveShapeIntoUnion(shape) {
  if (!shape.anyOf) return shape;
  const entries = Object.entries(shape);
  const rest = Object.fromEntries(entries.filter(([key]) => !BESIDE_UNION.includes(key)));
  if (Object.keys(rest).length === 0) return shape;
  return {
    ...Object.fromEntries(entries.filter(([key]) => BESIDE_UNION.includes(key))),
    anyOf: shape.anyOf.map((branch) => mergeShapes(branch, rest))
  };
}
function saysShape(branch) {
  return ["type", "properties", "items", "enum", "anyOf"].some((key) => branch[key] !== void 0);
}
function applyUnion(shape, alternatives) {
  if (!Array.isArray(alternatives)) return shape;
  const resolved = alternatives.filter(isObject).map(resolveSchemaShape);
  const branches = resolved.filter((branch) => !isNullType(branch.type));
  const holder = branches.length < resolved.length ? { ...shape, nullable: true } : shape;
  if (branches.length === 1) return mergeShapes(holder, branches[0]);
  if (!branches.some(saysShape)) {
    if (branches.length > 0) {
      logger.debug("Tool schema union says nothing about the shape; leaving it out for Gemini", {
        context: "schema-shape.applyUnion",
        branches: branches.length
      });
    }
    return holder;
  }
  return mergeShapes(holder, { anyOf: branches });
}
function resolveSchemaShape(schema) {
  const { allOf, anyOf, oneOf, ...own } = schema;
  let shape = own;
  if (Array.isArray(shape.type)) {
    const types = shape.type.filter((type) => !isNullType(type));
    if (types.length < shape.type.length) {
      shape = types.length > 0 ? { ...shape, nullable: true } : { ...shape, type: "null" };
    }
    if (types.length > 0) shape = { ...shape, type: types.length === 1 ? types[0] : types };
  }
  shape = resolveValues(shape);
  if (Array.isArray(allOf)) {
    for (const part of allOf.filter(isObject)) shape = mergeShapes(shape, resolveSchemaShape(part));
  }
  return applyUnion(applyUnion(shape, anyOf), oneOf);
}
function arrayItems(shape) {
  const { items, prefixItems } = shape;
  const members = Array.isArray(items) ? items : Array.isArray(prefixItems) ? [...prefixItems, items] : void 0;
  const distinct = members && [...new Map(members.filter(isObject).map((m) => [JSON.stringify(m), m])).values()];
  const element = resolveSchemaShape(distinct ? { anyOf: distinct } : isObject(items) ? items : {});
  if (saysShape(element)) return element;
  logger.debug("Tool schema array does not say what it holds; sending its items to Gemini as strings", {
    context: "schema-shape.arrayItems"
  });
  return { ...element, type: "string" };
}
function fitValuesToGemini(shape) {
  const fitted = { ...shape };
  const type = typeof shape.type === "string" ? shape.type.toLowerCase() : "";
  const isStringEnum = type === "string" && Array.isArray(shape.enum) && shape.enum.every((value) => typeof value === "string" && value !== "");
  if (!isStringEnum) delete fitted.enum;
  if (!FORMATS[type]?.includes(shape.format)) delete fitted.format;
  const dropped = ["enum", "format"].filter((key) => shape[key] !== void 0 && !(key in fitted));
  if (dropped.length > 0) {
    logger.debug("Tool schema has values Gemini refuses; leaving them out", {
      context: "schema-shape.fitValuesToGemini",
      type: shape.type,
      dropped
    });
  }
  if (type === "array") fitted.items = arrayItems(shape);
  return fitted;
}

// plugins/dist/qtap-plugin-google/provider.ts
var logger2 = (0, import_runtime3.createPluginLogger)("qtap-plugin-google");
var GOOGLE_SUPPORTED_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp"
];
var SAFETY_CATEGORIES = [
  "HARM_CATEGORY_HATE_SPEECH",
  "HARM_CATEGORY_SEXUALLY_EXPLICIT",
  "HARM_CATEGORY_DANGEROUS_CONTENT",
  "HARM_CATEGORY_HARASSMENT"
];
var UNSUPPORTED_SCHEMA_FIELDS = [
  // Bug 125: Google refuses `additionalProperties` anywhere inside a
  // declaration — the top-level one is dropped by construction (only
  // `properties` + `required` are forwarded), but the one Zod emits on an
  // array's `items` object (wardrobe_wear / wardrobe_take_off `operations`)
  // reached the wire and 400'd the whole tool-enabled turn.
  "additionalProperties",
  "propertyNames",
  "additionalItems",
  "contains",
  "patternProperties",
  "dependencies",
  "if",
  "then",
  "else",
  "not",
  "$schema",
  "$id",
  "$ref",
  "$comment",
  "definitions",
  "$defs",
  "examples",
  "default",
  "const",
  "contentMediaType",
  "contentEncoding",
  // Zod's .positive() / .gt() / .lt() emit exclusive bounds (wardrobe_history's
  // `limit`), which Gemini refuses as an unknown field and 400s the whole
  // tool-enabled turn. `minimum` / `maximum` stay: Gemini takes those.
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "uniqueItems",
  "readOnly",
  "writeOnly",
  "deprecated",
  // The rest of JSON Schema and OpenAPI that Gemini's own Schema has no field
  // for. An MCP tool's inlined definitions bring them in (#948).
  "discriminator",
  "$anchor",
  "$dynamicRef",
  "$dynamicAnchor",
  "prefixItems",
  "minContains",
  "maxContains",
  "unevaluatedItems",
  "unevaluatedProperties",
  "dependentSchemas",
  "dependentRequired",
  "contentSchema"
];
function sanitizeSchemaForGoogle(schema) {
  if (!schema || typeof schema !== "object") {
    return schema;
  }
  if (Array.isArray(schema)) {
    return schema.map(sanitizeSchemaForGoogle);
  }
  const sanitized = {};
  const shape = fitValuesToGemini(resolveSchemaShape(schema));
  for (const [key, value] of Object.entries(shape)) {
    if (UNSUPPORTED_SCHEMA_FIELDS.includes(key)) {
      continue;
    }
    if (key === "type") {
      if (typeof value === "string") {
        sanitized[key] = value.toUpperCase();
        continue;
      } else if (Array.isArray(value)) {
        sanitized[key] = value.map((v) => typeof v === "string" ? v.toUpperCase() : v);
        continue;
      }
    }
    if (key === "properties" && value && typeof value === "object" && !Array.isArray(value)) {
      sanitized[key] = sanitizePropertiesForGoogle(value);
      continue;
    }
    if (key === "required" && Array.isArray(value)) {
      const declared = value.filter((name) => Object.hasOwn(shape.properties ?? {}, name));
      if (declared.length < value.length) {
        logger2.debug("Tool schema requires undeclared properties; leaving their names out for Gemini", {
          context: "sanitizeSchemaForGoogle",
          undeclared: value.length - declared.length
        });
      }
      if (declared.length > 0) sanitized[key] = declared;
      continue;
    }
    if (value && typeof value === "object") {
      sanitized[key] = sanitizeSchemaForGoogle(value);
    } else {
      sanitized[key] = value;
    }
  }
  return sanitized;
}
function sanitizePropertiesForGoogle(properties) {
  return Object.fromEntries(
    Object.entries(properties).map(([name, schema]) => [name, sanitizeSchemaForGoogle(schema)])
  );
}
var GoogleProvider = class {
  constructor() {
    this.supportsFileAttachments = true;
    this.supportedMimeTypes = GOOGLE_SUPPORTED_MIME_TYPES;
    this.supportsWebSearch = true;
  }
  /**
   * Check if a model is a Gemini thinking model that requires special response handling
   * These models may return content in 'thought' parts that need to be extracted differently
   * They also require thought signatures on ALL model responses when tools are enabled
   */
  isThinkingModel(modelName) {
    const lowerName = modelName.toLowerCase();
    if (lowerName.includes("gemini-3") || lowerName.includes("gemini-3.")) {
      return true;
    }
    const thinkingModels = [
      "gemini-2.5-pro",
      "gemini-2.5-flash",
      // Rolling aliases that currently resolve to Gemini 3 (thinking) models.
      // Without these, `gemini-pro-latest` / `gemini-flash-latest` slip through
      // the substring checks above, so thinking is never requested.
      "gemini-pro-latest",
      "gemini-flash-latest",
      "gemini-flash-lite-latest"
    ];
    return thinkingModels.some((m) => lowerName.includes(m.toLowerCase()));
  }
  /**
   * Whether a model belongs to the Gemini 3 family, which configures thinking
   * via `thinkingLevel` (string) rather than the legacy `thinkingBudget`
   * (numeric token ceiling). Sending `thinkingBudget` to a Gemini 3 model is
   * accepted for backward-compat but treats the value as a ceiling, so the
   * model can (and does, on simple turns) spend zero thinking tokens and return
   * no thought summary. The rolling `-latest` aliases currently resolve to
   * Gemini 3 (e.g. `gemini-pro-latest` → `gemini-3.1-pro-preview`).
   */
  isGemini3Model(modelName) {
    const lowerName = modelName.toLowerCase();
    if (lowerName.includes("gemini-3")) {
      return true;
    }
    return lowerName.includes("gemini-pro-latest") || lowerName.includes("gemini-flash-latest") || lowerName.includes("gemini-flash-lite-latest");
  }
  /**
   * Check if a model supports function calling (tools)
   * Some models like image-specialized models do not support function calling
   */
  supportsToolCalling(modelName) {
    const noToolsModels = [
      "gemini-2.5-flash-image",
      // Image generation model, no function calling
      "gemini-2.0-flash-exp-image-generation",
      // Experimental image model
      "imagen"
      // Imagen models don't support function calling
    ];
    const lowerName = modelName.toLowerCase();
    if (noToolsModels.some((m) => lowerName.includes(m.toLowerCase()))) {
      return false;
    }
    if (lowerName.includes("-image") && !lowerName.includes("vision")) {
      return false;
    }
    return true;
  }
  /**
   * Extract thought signature from Google Gemini response
   * Gemini puts `thoughtSignature` on the part it belongs to, beside the
   * content: on the (first) function-call part when the model calls a tool,
   * on the first part for Gemini 2.5, and on the final part of a plain reply
   * for Gemini 3 — not necessarily the first part (#545). A signed call part
   * wins, since that is the signature Gemini requires back; otherwise the
   * first part that carries one.
   * This must be stored and passed back for multi-turn function calling conversations
   */
  extractThoughtSignature(response) {
    try {
      const candidates = response?.candidates;
      if (!candidates || !Array.isArray(candidates) || candidates.length === 0) {
        return void 0;
      }
      const parts = candidates[0]?.content?.parts;
      if (!parts || !Array.isArray(parts) || parts.length === 0) {
        return void 0;
      }
      const signedCall = parts.find((part) => part?.functionCall && part.thoughtSignature);
      if (signedCall) {
        return signedCall.thoughtSignature;
      }
      const signed = parts.find((part) => part?.thoughtSignature);
      if (signed) {
        return signed.thoughtSignature;
      }
      for (const part of parts) {
        if (part?.functionCall?.thoughtSignature) {
          return part.functionCall.thoughtSignature;
        }
      }
      return void 0;
    } catch (error) {
      logger2.warn("Error extracting thought signature", {
        context: "GoogleProvider.extractThoughtSignature",
        error: error instanceof Error ? error.message : String(error)
      });
      return void 0;
    }
  }
  /**
   * Fold a blocked prompt's `promptFeedback` into a streamed raw response, and
   * surface its `blockReason` as the first candidate's `finishReason` when the
   * provider made no candidate at all. Leaves an ordinary response untouched.
   */
  withBlockReason(raw, promptFeedback) {
    const feedback = raw.promptFeedback ?? promptFeedback;
    const blockReason = feedback?.blockReason;
    if (!blockReason) return raw;
    logger2.warn("Google blocked the prompt (streaming)", {
      context: "GoogleProvider.streamMessage",
      blockReason
    });
    const candidates = Array.isArray(raw.candidates) && raw.candidates.length > 0 ? raw.candidates : [{ finishReason: blockReason }];
    return { ...raw, promptFeedback: feedback, candidates };
  }
  /**
   * Put the function-call parts that arrived on earlier streamed chunks onto
   * the final raw response, ahead of the last chunk's own parts, so the host
   * (which reads a turn's tool calls from the final chunk's `rawResponse`)
   * sees every call of the stream, each with its thought signature (#544).
   * Leaves the response untouched when every call came on the last chunk.
   */
  withEarlierCalls(raw, earlierCallParts) {
    if (earlierCallParts.length === 0) return raw;
    logger2.debug("Carrying function calls from earlier streamed chunks onto the final response", {
      context: "GoogleProvider.streamMessage",
      earlierCallCount: earlierCallParts.length
    });
    const candidates = Array.isArray(raw.candidates) && raw.candidates.length > 0 ? [...raw.candidates] : [{ index: 0 }];
    const first = candidates[0] ?? {};
    const content = first.content ?? {};
    candidates[0] = {
      ...first,
      content: {
        ...content,
        parts: [...earlierCallParts, ...Array.isArray(content.parts) ? content.parts : []],
        role: content.role ?? "model"
      }
    };
    return { ...raw, candidates };
  }
  /**
   * Extract text content from Gemini response
   * For thinking models, we need to filter out thought parts and get actual response text
   */
  extractTextFromResponse(response, modelName) {
    try {
      if (response?.text) {
        return response.text;
      }
      const candidates = response?.candidates;
      if (!candidates || !Array.isArray(candidates) || candidates.length === 0) {
        logger2.warn("No candidates found in Google response", {
          context: "GoogleProvider.extractTextFromResponse",
          modelName,
          blockReason: response?.promptFeedback?.blockReason
        });
        return "";
      }
      const firstCandidate = candidates[0];
      const parts = firstCandidate?.content?.parts;
      if (!parts || !Array.isArray(parts) || parts.length === 0) {
        const content = firstCandidate?.content;
        logger2.warn("No parts found in Google response candidate", {
          context: "GoogleProvider.extractTextFromResponse",
          modelName,
          finishReason: firstCandidate?.finishReason
        });
        if (content?.text) {
          return content.text;
        }
        return "";
      }
      const textParts = [];
      for (const part of parts) {
        if (part.functionCall || part.thought === true) {
          continue;
        }
        if (part.text) {
          textParts.push(part.text);
        }
      }
      return textParts.join("");
    } catch (error) {
      logger2.warn("Error extracting text from response", {
        context: "GoogleProvider.extractTextFromResponse",
        modelName,
        error: error instanceof Error ? error.message : String(error)
      });
      return "";
    }
  }
  /**
   * Format messages for the Google Gemini API
   * Converts from Quilltap's message format to Google's content format
   */
  formatMessagesForGoogle(messages, modelName, hasTools) {
    const sent = [];
    const failed = [];
    const isThinking = this.isThinkingModel(modelName);
    let systemInstruction;
    let nonSystemMessages = messages;
    const systemMessages = messages.filter((m) => m.role === "system");
    if (systemMessages.length > 0) {
      systemInstruction = systemMessages.map((m) => m.content).join("\n\n");
      nonSystemMessages = messages.filter((m) => m.role !== "system");
    }
    let shouldDisableTools = false;
    if (hasTools && !this.supportsToolCalling(modelName)) {
      shouldDisableTools = true;
      logger2.info("Disabling tools - model does not support function calling", {
        context: "GoogleProvider.formatMessagesForGoogle",
        modelName
      });
    }
    if (!shouldDisableTools && isThinking && hasTools) {
      const assistantMessages = nonSystemMessages.filter((m) => m.role === "assistant");
      const unsignedCallTurns = assistantMessages.filter(
        (m) => Array.isArray(m.toolCalls) && m.toolCalls.length > 0 && !m.thoughtSignature
      );
      if (unsignedCallTurns.length > 0) {
        shouldDisableTools = true;
        logger2.warn("Disabling tools for thinking model: replayed function calls have no thought signature", {
          context: "GoogleProvider.formatMessagesForGoogle",
          unsignedCallTurns: unsignedCallTurns.length,
          totalAssistantMessages: assistantMessages.length,
          modelName
        });
      } else {
        logger2.debug("Thinking model keeps its tools: no unsigned function-call turns in history", {
          context: "GoogleProvider.formatMessagesForGoogle",
          unsignedTextTurns: assistantMessages.filter((m) => !m.thoughtSignature).length,
          totalAssistantMessages: assistantMessages.length,
          modelName
        });
      }
    }
    const mergedMessages = [];
    for (const msg of nonSystemMessages) {
      const lastMsg = mergedMessages[mergedMessages.length - 1];
      if (lastMsg && lastMsg.role === "user" && msg.role === "user" && !msg.toolCallId) {
        lastMsg.content = lastMsg.content + "\n\n" + msg.content;
        if (msg.attachments) {
          lastMsg.attachments = [...lastMsg.attachments || [], ...msg.attachments];
        }
      } else {
        mergedMessages.push({ ...msg });
      }
    }
    const contents = [];
    let pendingToolResponses = [];
    const flushToolResponses = () => {
      if (pendingToolResponses.length > 0) {
        contents.push({
          role: "user",
          parts: pendingToolResponses
        });
        pendingToolResponses = [];
      }
    };
    for (const msg of mergedMessages) {
      if (msg.role === "tool" || msg.toolCallId) {
        let responseData;
        try {
          responseData = JSON.parse(msg.content);
        } catch {
          responseData = { result: msg.content };
        }
        const functionName = msg.name || msg.toolCallId || "unknown_function";
        pendingToolResponses.push({
          functionResponse: {
            name: functionName,
            response: responseData
          }
        });
        continue;
      }
      flushToolResponses();
      const parts = [];
      if (msg.role === "assistant" && msg.toolCalls && msg.toolCalls.length > 0) {
        if (msg.content) {
          parts.push({ text: msg.content });
        }
        let signatureReplayed = false;
        for (const toolCall of msg.toolCalls) {
          let args;
          try {
            args = typeof toolCall.function.arguments === "string" ? JSON.parse(toolCall.function.arguments) : toolCall.function.arguments;
          } catch {
            args = {};
          }
          const callPart = {
            functionCall: {
              name: toolCall.function.name,
              args
            }
          };
          if (msg.thoughtSignature && !signatureReplayed) {
            callPart.thoughtSignature = msg.thoughtSignature;
            signatureReplayed = true;
          }
          parts.push(callPart);
        }
        contents.push({
          role: "model",
          parts
        });
        continue;
      }
      if (msg.content) {
        const textPart = { text: msg.content };
        if (msg.role === "assistant" && msg.thoughtSignature) {
          textPart.thoughtSignature = msg.thoughtSignature;
        }
        parts.push(textPart);
      }
      if (msg.attachments && msg.attachments.length > 0) {
        for (const attachment of msg.attachments) {
          if (!this.supportedMimeTypes.includes(attachment.mimeType)) {
            logger2.warn("Unsupported attachment type", {
              context: "GoogleProvider.formatMessagesForGoogle",
              mimeType: attachment.mimeType
            });
            failed.push({
              id: attachment.id,
              error: `Unsupported file type: ${attachment.mimeType}. Google supports: ${this.supportedMimeTypes.join(", ")}`
            });
            continue;
          }
          if (!attachment.data) {
            logger2.warn("Attachment data not loaded", {
              context: "GoogleProvider.formatMessagesForGoogle",
              attachmentId: attachment.id
            });
            failed.push({
              id: attachment.id,
              error: "File data not loaded"
            });
            continue;
          }
          parts.push({
            inlineData: {
              mimeType: attachment.mimeType,
              data: attachment.data
            }
          });
          sent.push(attachment.id);
        }
      }
      contents.push({
        role: msg.role === "assistant" ? "model" : "user",
        parts
      });
    }
    flushToolResponses();
    return { contents, systemInstruction, shouldDisableTools, attachmentResults: { sent, failed } };
  }
  async sendMessage(params, apiKey) {
    const tools = [];
    if (params.tools && params.tools.length > 0) {
      tools.push({
        functionDeclarations: params.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          parameters: {
            type: "OBJECT",
            // Sanitize properties to remove unsupported JSON Schema fields
            properties: sanitizePropertiesForGoogle(tool.parameters?.properties || {}),
            required: tool.parameters?.required || []
          }
        }))
      });
    }
    if (params.webSearchEnabled) {
      tools.push({ googleSearch: {} });
    }
    const hasTools = tools.length > 0;
    const { contents, systemInstruction, shouldDisableTools, attachmentResults } = this.formatMessagesForGoogle(params.messages, params.model, hasTools);
    const config2 = {
      // Safety settings - set to minimum blocking
      safetySettings: SAFETY_CATEGORIES.map((category) => ({
        category,
        threshold: "BLOCK_NONE"
      })),
      // Generation config
      temperature: params.temperature ?? 0.7,
      maxOutputTokens: params.maxTokens ?? 4096,
      topP: params.topP ?? 1
    };
    if (systemInstruction) {
      config2.systemInstruction = systemInstruction;
    }
    if (hasTools && !shouldDisableTools) {
      config2.tools = tools;
    } else if (shouldDisableTools) {
      logger2.info("Tools disabled for this request due to model limitations or legacy messages", {
        context: "GoogleProvider.sendMessage",
        toolCount: tools.length
      });
    }
    if (params.stop) {
      config2.stopSequences = Array.isArray(params.stop) ? params.stop : [params.stop];
    }
    if (this.isThinkingModel(params.model)) {
      const isG3 = this.isGemini3Model(params.model);
      if (!params.strictMaxTokens) {
        config2.thinkingConfig = isG3 ? { thinkingLevel: "high", includeThoughts: true } : { thinkingBudget: 4096, includeThoughts: true };
        config2.maxOutputTokens = Math.max(config2.maxOutputTokens, 8192);
      } else {
        config2.thinkingConfig = isG3 ? { thinkingLevel: "low", includeThoughts: true } : { thinkingBudget: 1024, includeThoughts: true };
      }
    }
    try {
      const response = await generateContent({
        apiKey,
        model: params.model,
        contents,
        config: config2,
        makeSignal: () => (0, import_runtime3.buildRequestAbortSignal)(params),
        timeoutMs: (0, import_runtime3.resolveRequestTimeoutMs)(params)
      });
      const text = this.extractTextFromResponse(response, params.model);
      const blockReason = response?.promptFeedback?.blockReason;
      const finishReason = blockReason ?? response.candidates?.[0]?.finishReason ?? "STOP";
      if (blockReason) {
        logger2.warn("Google blocked the prompt", {
          context: "GoogleProvider.sendMessage",
          model: params.model,
          blockReason
        });
      }
      const usage = response.usageMetadata;
      const thoughtSignature = this.extractThoughtSignature(response);
      let sendReasoningContent = "";
      try {
        const parts = response?.candidates?.[0]?.content?.parts;
        if (Array.isArray(parts)) {
          for (const part of parts) {
            if (part.thought === true && part.text) {
              sendReasoningContent += part.text;
            }
          }
        }
      } catch {
      }
      const { usage: tokenUsage, cacheUsage } = (0, import_runtime3.normalizeCacheUsage)({
        prompt: usage?.promptTokenCount,
        completion: usage?.candidatesTokenCount,
        total: usage?.totalTokenCount,
        cacheReads: usage?.cachedContentTokenCount
      });
      return {
        content: text,
        finishReason,
        usage: tokenUsage,
        // The response as a plain object (no getters) for Zod validation
        raw: {
          ...JSON.parse(JSON.stringify(response)),
          functionCalls: response.functionCalls ? response.functionCalls.map((fc) => ({ name: fc.name, args: fc.args })) : void 0
        },
        attachmentResults,
        thoughtSignature,
        ...cacheUsage ? { cacheUsage } : {},
        ...sendReasoningContent ? { reasoningContent: sendReasoningContent } : {}
      };
    } catch (error) {
      logger2.error("Error calling Google Gemini API", {
        context: "GoogleProvider.sendMessage",
        model: params.model,
        error: error instanceof Error ? error.message : String(error)
      });
      throw error;
    }
  }
  async *streamMessage(params, apiKey) {
    const tools = [];
    if (params.tools && params.tools.length > 0) {
      tools.push({
        functionDeclarations: params.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          parameters: {
            type: "OBJECT",
            // Sanitize properties to remove unsupported JSON Schema fields
            properties: sanitizePropertiesForGoogle(tool.parameters?.properties || {}),
            required: tool.parameters?.required || []
          }
        }))
      });
    }
    if (params.webSearchEnabled) {
      tools.push({ googleSearch: {} });
    }
    const hasTools = tools.length > 0;
    const { contents, systemInstruction, shouldDisableTools, attachmentResults } = this.formatMessagesForGoogle(params.messages, params.model, hasTools);
    const config2 = {
      // Safety settings - set to minimum blocking
      safetySettings: SAFETY_CATEGORIES.map((category) => ({
        category,
        threshold: "BLOCK_NONE"
      })),
      // Generation config
      temperature: params.temperature ?? 0.7,
      maxOutputTokens: params.maxTokens ?? 4096,
      topP: params.topP ?? 1
    };
    if (systemInstruction) {
      config2.systemInstruction = systemInstruction;
    }
    if (hasTools && !shouldDisableTools) {
      config2.tools = tools;
    } else if (shouldDisableTools) {
      logger2.info("Tools disabled for this stream request due to model limitations or legacy messages", {
        context: "GoogleProvider.streamMessage",
        toolCount: tools.length
      });
    }
    if (params.stop) {
      config2.stopSequences = Array.isArray(params.stop) ? params.stop : [params.stop];
    }
    if (this.isThinkingModel(params.model)) {
      const isG3 = this.isGemini3Model(params.model);
      if (!params.strictMaxTokens) {
        config2.thinkingConfig = isG3 ? { thinkingLevel: "high", includeThoughts: true } : { thinkingBudget: 4096, includeThoughts: true };
        config2.maxOutputTokens = Math.max(config2.maxOutputTokens, 8192);
      } else {
        config2.thinkingConfig = isG3 ? { thinkingLevel: "low", includeThoughts: true } : { thinkingBudget: 1024, includeThoughts: true };
      }
    }
    try {
      const hasBudget = typeof params.requestTimeoutMs === "number" && params.requestTimeoutMs > 0;
      const response = await streamGenerateContent({
        apiKey,
        model: params.model,
        contents,
        config: config2,
        makeSignal: () => hasBudget ? (0, import_runtime3.buildRequestAbortSignal)(params) : void 0,
        timeoutMs: hasBudget ? params.requestTimeoutMs : void 0
      });
      let totalStreamedContent = "";
      const isThinking = this.isThinkingModel(params.model);
      let lastResponse = null;
      let streamReasoning = "";
      let partsSeen = 0;
      let thoughtPartsWithText = 0;
      let thoughtPartsNoText = 0;
      let textParts = 0;
      let promptFeedback = null;
      const earlierCallParts = [];
      for await (const chunk of response) {
        if (lastResponse) {
          for (const part of lastResponse.candidates?.[0]?.content?.parts ?? []) {
            if (part?.functionCall) earlierCallParts.push(JSON.parse(JSON.stringify(part)));
          }
        }
        lastResponse = chunk;
        if (chunk?.promptFeedback?.blockReason) {
          promptFeedback = chunk.promptFeedback;
        }
        const candidates = chunk.candidates;
        if (candidates && candidates.length > 0) {
          const parts = candidates[0]?.content?.parts || [];
          for (const part of parts) {
            partsSeen++;
            if (part.functionCall) {
              continue;
            }
            if (part.thought === true && part.text) {
              thoughtPartsWithText++;
              streamReasoning += part.text;
              yield { content: "", done: false, reasoningContent: streamReasoning };
              continue;
            }
            if (part.thought === true) {
              thoughtPartsNoText++;
              continue;
            }
            if (part.text) {
              textParts++;
              totalStreamedContent += part.text;
              yield {
                content: part.text,
                done: false
              };
            }
          }
        }
      }
      const finalRaw = lastResponse ? this.withEarlierCalls(
        this.withBlockReason(JSON.parse(JSON.stringify(lastResponse)), promptFeedback),
        earlierCallParts
      ) : void 0;
      const usage = lastResponse?.usageMetadata;
      const thoughtSignature = this.extractThoughtSignature(finalRaw);
      let finalContent = "";
      if (isThinking && !totalStreamedContent && lastResponse) {
        finalContent = this.extractTextFromResponse(lastResponse, params.model);
      }
      const { usage: tokenUsage, cacheUsage } = (0, import_runtime3.normalizeCacheUsage)({
        prompt: usage?.promptTokenCount,
        completion: usage?.candidatesTokenCount,
        total: usage?.totalTokenCount,
        cacheReads: usage?.cachedContentTokenCount
      });
      yield {
        content: finalContent,
        done: true,
        usage: tokenUsage,
        attachmentResults,
        // The response as a plain object (no getters) for Zod validation. A
        // blocked prompt's `promptFeedback` is carried over, and its
        // blockReason stands in as the candidate's finish reason when there
        // is no candidate — the host reads `candidates[0].finishReason`.
        // Function calls from earlier chunks ride on it too (#544).
        rawResponse: finalRaw,
        // usage lives in usageMetadata on the Gemini response — preserve the
        // full provider-shape sub-object (incl. cachedContentTokenCount) for
        // cache-instrumentation diagnostics.
        rawProviderUsage: usage ? JSON.parse(JSON.stringify(usage)) : null,
        thoughtSignature,
        ...cacheUsage ? { cacheUsage } : {},
        ...streamReasoning ? { reasoningContent: streamReasoning } : {}
      };
    } catch (error) {
      logger2.error("Error streaming from Google Gemini API", {
        context: "GoogleProvider.streamMessage",
        model: params.model,
        error: error instanceof Error ? error.message : String(error)
      });
      throw error;
    }
  }
  async validateApiKey(apiKey) {
    try {
      await checkKeyWithModelList(apiKey);
      return true;
    } catch (error) {
      logger2.error("Google API key validation failed", { context: "GoogleProvider.validateApiKey" }, error instanceof Error ? error : void 0);
      return false;
    }
  }
  /**
   * The key's chat models, or `[]` when the list cannot be fetched whole.
   * Never a built-in list in its place: the host saves what this answers as
   * all that Google offers (#1086).
   */
  async getAvailableModels(apiKey) {
    try {
      const modelList = [];
      for await (const model of listModels(apiKey)) {
        if (model.supportedActions?.includes("generateContent")) {
          const modelId = model.name?.replace("models/", "") || model.name;
          if (modelId) {
            modelList.push(modelId);
          }
        }
      }
      logger2.info("Fetched available Google models", {
        context: "GoogleProvider.getAvailableModels",
        count: modelList.length
      });
      return modelList;
    } catch (error) {
      logger2.error("Failed to fetch Google models", { context: "GoogleProvider.getAvailableModels" }, error instanceof Error ? error : void 0);
      return [];
    }
  }
  /**
   * Get metadata for a specific model, including warnings and recommendations.
   * Returns warnings for models with known issues or limitations.
   */
  getModelMetadata(modelId) {
    const lowerModelId = modelId.toLowerCase();
    if (lowerModelId.includes("gemini-3-pro") && !lowerModelId.includes("image")) {
      return {
        id: modelId,
        displayName: "Gemini 3 Pro",
        experimental: true,
        warnings: [
          {
            level: "info",
            message: "This is a thinking/reasoning model. Responses may take longer as the model reasons through complex problems."
          }
        ]
      };
    }
    if (lowerModelId.includes("gemini-3") && lowerModelId.includes("image")) {
      return {
        id: modelId,
        displayName: "Gemini 3 Pro Image",
        experimental: true,
        warnings: [
          {
            level: "info",
            message: "This model supports high-quality image generation with reasoning capabilities."
          }
        ],
        missingCapabilities: ["function-calling"]
      };
    }
    if (lowerModelId.includes("-image") && !lowerModelId.includes("vision")) {
      return {
        id: modelId,
        displayName: modelId.includes("2.5") ? "Gemini 2.5 Flash Image" : "Image Model",
        warnings: [
          {
            level: "info",
            message: "This model is optimized for image generation and does not support function calling (tools like memory search will be disabled)."
          }
        ],
        missingCapabilities: ["function-calling", "tools"]
      };
    }
    if (lowerModelId.includes("imagen")) {
      return {
        id: modelId,
        displayName: modelId.includes("4-fast") ? "Imagen 4 Fast" : "Imagen 4",
        warnings: [
          {
            level: "info",
            message: "Imagen models are specialized for image generation only and do not support chat or function calling."
          }
        ],
        missingCapabilities: ["chat", "function-calling", "tools"]
      };
    }
    if (lowerModelId.includes("gemini-2.0")) {
      return {
        id: modelId,
        displayName: "Gemini 2.0",
        warnings: [
          {
            level: "warning",
            message: "Gemini 2.0 models are being deprecated on March 3, 2026. Consider switching to Gemini 2.5 or newer."
          }
        ]
      };
    }
    if (lowerModelId === "gemini-pro-latest") {
      return {
        id: modelId,
        displayName: "Gemini 3 Pro (Latest)",
        experimental: true,
        warnings: [
          {
            level: "info",
            message: "This is Gemini 3 Pro, a thinking/reasoning model. Responses may take longer as the model reasons through complex problems."
          }
        ]
      };
    }
    if (lowerModelId.includes("gemini-1.5")) {
      return {
        id: modelId,
        displayName: modelId.includes("pro") ? "Gemini 1.5 Pro" : "Gemini 1.5 Flash",
        warnings: [
          {
            level: "info",
            message: "Gemini 1.5 models are an older generation. For best results, consider using Gemini 2.5 or 3 models."
          }
        ]
      };
    }
    return void 0;
  }
  /**
   * Get metadata for all models with special warnings or recommendations.
   */
  async getModelsWithMetadata(_apiKey) {
    const modelsWithWarnings = [
      "gemini-3-pro-preview",
      "gemini-3-pro-image-preview",
      "gemini-2.5-flash-image",
      "gemini-2.0-flash",
      "gemini-pro-latest"
    ];
    return modelsWithWarnings.map((modelId) => this.getModelMetadata(modelId)).filter((m) => m !== void 0);
  }
};

// plugins/dist/qtap-plugin-google/model-catalog.ts
var import_runtime4 = require("@quilltap/plugin-sdk/runtime");
var logger3 = (0, import_runtime4.createPluginLogger)("qtap-plugin-google");
var MODELS_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models";
var PAGE_SIZE = 1e3;
var MAX_PAGES = 20;
function positiveInt(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : void 0;
}
async function fetchGoogleModelCatalog(apiKey) {
  const catalog = [];
  let pageToken;
  for (let page = 0; page < MAX_PAGES; page++) {
    const params = new URLSearchParams({ pageSize: String(PAGE_SIZE) });
    if (pageToken) params.set("pageToken", pageToken);
    const response = await fetch(`${MODELS_ENDPOINT}?${params.toString()}`, {
      method: "GET",
      headers: {
        // Key goes in a header so it never lands in a URL or a log line
        "x-goog-api-key": apiKey,
        "User-Agent": (0, import_runtime4.getQuilltapUserAgent)()
      },
      signal: (0, import_runtime4.callSignal)("modelList")
    });
    if (!response.ok) {
      logger3.error("Google model catalog request failed", {
        context: "getModelCatalog",
        status: response.status,
        page
      });
      throw new Error(`Google models.list failed: ${response.status} ${response.statusText}`);
    }
    const data = await response.json();
    for (const model of data.models ?? []) {
      if (!model.name || !model.supportedGenerationMethods?.includes("generateContent")) continue;
      const id = model.name.replace(/^models\//, "");
      const info = {
        id,
        name: model.displayName || id,
        contextWindow: positiveInt(model.inputTokenLimit),
        maxOutputTokens: positiveInt(model.outputTokenLimit)
      };
      if (typeof model.thinking === "boolean") {
        info.supportsThinking = model.thinking;
      }
      catalog.push(info);
    }
    pageToken = data.nextPageToken || void 0;
    if (!pageToken) break;
  }
  logger3.debug("Fetched Google model catalog", { context: "getModelCatalog", count: catalog.length });
  return catalog;
}

// plugins/dist/qtap-plugin-google/image-provider.ts
var import_runtime5 = require("@quilltap/plugin-sdk/runtime");
var logger4 = (0, import_runtime5.createPluginLogger)("qtap-plugin-google");
var GEMINI_IMAGE_SAFETY_FINISH_REASONS = /* @__PURE__ */ new Set(["IMAGE_SAFETY", "SAFETY", "PROHIBITED_CONTENT"]);
function googleImageError(message, status, reason) {
  const rejection = (0, import_runtime5.toModerationRejection)(
    { message, status, code: reason },
    {
      pluginName: "qtap-plugin-google",
      providerName: "Google",
      phrases: ["responsible ai"],
      patterns: [/safety (filter|system|reasons?|policy)/i, /blocked\b.*\bsafety|\bsafety\b.*\bblocked/i]
    }
  );
  return rejection instanceof Error ? rejection : new Error(message);
}
var GEMINI_IMAGE_MODELS = [
  "gemini-2.5-flash-image",
  "gemini-3-pro-image-preview"
];
var DEFAULT_IMAGE_MODEL = "gemini-2.5-flash-image";
var IMAGEN_MODEL_MAP = {
  "imagen-4": "imagen-4.0-generate-001",
  "imagen-4-fast": "imagen-4.0-fast-generate-001"
};
var GoogleImagenProvider = class {
  constructor() {
    this.provider = "GOOGLE";
    this.supportedModels = [...GEMINI_IMAGE_MODELS];
  }
  /**
   * Check if a model uses the Gemini generateContent API.
   * Any gemini-* model routes here — live-fetched IDs (e.g.
   * gemini-2.0-flash-preview-image-generation) must not fall through to the
   * Imagen predict endpoint, which only serves imagen-* models.
   */
  isGeminiImageModel(model) {
    return model.startsWith("gemini") || GEMINI_IMAGE_MODELS.some(
      (m) => model === m || model.startsWith(`${m}-`) || model.includes(m)
    );
  }
  async generateImage(params, apiKey) {
    const model = params.model ?? DEFAULT_IMAGE_MODEL;
    logger4.debug("Google image generation model chosen", {
      context: "GoogleImagenProvider.generateImage",
      model,
      named: params.model !== void 0
    });
    if (this.isGeminiImageModel(model)) {
      return this.generateWithGemini(params, apiKey, model);
    } else {
      return this.generateWithImagen(params, apiKey, model);
    }
  }
  /**
   * Generate images using Gemini's generateContent API
   * Used for: gemini-2.5-flash-image, gemini-3-pro-image-preview (Nano Banana Pro)
   */
  async generateWithGemini(params, apiKey, model) {
    const baseUrl = "https://generativelanguage.googleapis.com/v1beta";
    const endpoint = `${baseUrl}/models/${model}:generateContent`;
    const requestBody = {
      contents: [
        {
          parts: [{ text: params.prompt }]
        }
      ],
      generationConfig: {
        responseModalities: ["TEXT", "IMAGE"]
      }
    };
    const imageConfig = {};
    if (params.aspectRatio) {
      imageConfig.aspectRatio = params.aspectRatio;
    }
    const extendedParams = params;
    if (extendedParams.imageSize) {
      imageConfig.imageSize = extendedParams.imageSize;
    }
    if (Object.keys(imageConfig).length > 0) {
      requestBody.generationConfig.imageConfig = imageConfig;
    }
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "x-goog-api-key": apiKey,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(requestBody),
      signal: (0, import_runtime5.callSignal)("image")
    });
    if (!response.ok) {
      const error = await response.json();
      logger4.error("Gemini API error", {
        context: "GoogleImagenProvider.generateWithGemini",
        status: response.status,
        errorMessage: error.error?.message
      });
      const message = error.error?.message || `Gemini API error: ${response.status}`;
      throw googleImageError(message, response.status, error.error?.status);
    }
    const data = await response.json();
    const images = [];
    let textResponse = "";
    const candidate = data.candidates?.[0];
    if (candidate?.content?.parts) {
      for (const part of candidate.content.parts) {
        if (part.inlineData) {
          images.push({
            data: part.inlineData.data,
            mimeType: part.inlineData.mimeType || "image/png"
          });
        } else if (part.text) {
          textResponse = part.text;
        }
      }
    }
    if (images.length === 0) {
      const finishReason = candidate?.finishReason;
      const blockReason = data.promptFeedback?.blockReason;
      if (finishReason && GEMINI_IMAGE_SAFETY_FINISH_REASONS.has(finishReason) || blockReason) {
        const reason = blockReason || finishReason;
        logger4.warn("Gemini withheld the image on safety grounds", {
          context: "GoogleImagenProvider.generateWithGemini",
          finishReason,
          blockReason
        });
        throw new import_runtime5.ModerationRejectionError(
          `Gemini declined to generate this image (${reason})${textResponse ? `: ${textResponse}` : ""}`,
          void 0,
          reason,
          "qtap-plugin-google"
        );
      }
      throw new Error(
        textResponse || "No images returned from Gemini API"
      );
    }
    return {
      images,
      raw: data
    };
  }
  /**
   * Generate images using Imagen's predict API
   * Reached only by a stored profile that names a retired Imagen model
   * (imagen-4, imagen-4-fast) or another non-Gemini name; Google answers it.
   */
  async generateWithImagen(params, apiKey, model) {
    const baseUrl = "https://generativelanguage.googleapis.com/v1beta";
    const apiModelId = IMAGEN_MODEL_MAP[model] || model;
    const endpoint = `${baseUrl}/models/${apiModelId}:predict`;
    const requestBody = {
      instances: [
        {
          prompt: params.prompt
        }
      ],
      parameters: {
        sampleCount: params.n ?? 1
      }
    };
    if (params.aspectRatio) {
      requestBody.parameters.aspectRatio = params.aspectRatio;
    }
    const extendedParams = params;
    if (extendedParams.seed !== void 0) {
      requestBody.parameters.seed = extendedParams.seed;
    }
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "x-goog-api-key": apiKey,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(requestBody),
      signal: (0, import_runtime5.callSignal)("image")
    });
    if (!response.ok) {
      const error = await response.json();
      logger4.error("Google Imagen API error", {
        context: "GoogleImagenProvider.generateWithImagen",
        status: response.status,
        errorMessage: error.error?.message
      });
      const message = error.error?.message || `Google Imagen API error: ${response.status}`;
      throw googleImageError(message, response.status, error.error?.status);
    }
    const data = await response.json();
    const predictions = data.predictions ?? [];
    const usable = predictions.filter(
      (pred) => typeof pred.bytesBase64Encoded === "string" && pred.bytesBase64Encoded.length > 0
    );
    if (usable.length === 0) {
      const filterReason = predictions.find((p) => typeof p.raiFilteredReason === "string")?.raiFilteredReason ?? data.raiFilteredReason ?? data.filteredReason ?? null;
      logger4.warn("Google Imagen returned no usable images (likely safety filter)", {
        context: "GoogleImagenProvider.generateWithImagen",
        predictionCount: predictions.length,
        filterReason
      });
      throw new import_runtime5.ModerationRejectionError(
        `Google Imagen rejected prompt by content policy${filterReason ? `: ${filterReason}` : ""}`,
        void 0,
        filterReason ?? void 0,
        "qtap-plugin-google"
      );
    }
    return {
      images: usable.map((pred) => ({
        data: pred.bytesBase64Encoded,
        mimeType: pred.mimeType || "image/png"
      })),
      raw: data
    };
  }
  async validateApiKey(apiKey) {
    try {
      const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models", {
        method: "GET",
        headers: {
          "x-goog-api-key": apiKey
        },
        signal: (0, import_runtime5.callSignal)("keyCheck")
      });
      const isValid = response.ok;
      return isValid;
    } catch (error) {
      logger4.error("Google API key validation failed for image generation", {
        context: "GoogleImagenProvider.validateApiKey"
      }, error instanceof Error ? error : void 0);
      return false;
    }
  }
  /**
   * List image-generation models.
   *
   * Without an API key this is the curated static list (friendly names).
   * With a key, the Gemini API's models list is paged through and filtered to
   * entries that genuinely produce images: imagen-* models exposing the
   * `predict` method, and gemini models with "image" in their ID exposing
   * `generateContent` (image-output Gemini variants carry it in the name).
   * Video models (veo-*) and text-only models never match. Throws on
   * transport failure or an empty result so the caller can fall back to
   * `supportedModels` and label the list as built-in rather than live.
   */
  async getAvailableModels(apiKey) {
    if (!apiKey) {
      return [...this.supportedModels];
    }
    const imageModels = [];
    let pageToken;
    do {
      const url = new URL("https://generativelanguage.googleapis.com/v1beta/models");
      url.searchParams.set("pageSize", "1000");
      if (pageToken) {
        url.searchParams.set("pageToken", pageToken);
      }
      const response = await fetch(url.toString(), {
        method: "GET",
        headers: { "x-goog-api-key": apiKey },
        signal: (0, import_runtime5.callSignal)("modelList")
      });
      if (!response.ok) {
        throw new Error(`Google models list failed: HTTP ${response.status}`);
      }
      const data = await response.json();
      for (const model of data.models ?? []) {
        const id = (model.name ?? "").replace(/^models\//, "");
        if (!id) continue;
        const methods = model.supportedGenerationMethods ?? [];
        const isImagen = id.startsWith("imagen-") && methods.includes("predict");
        const isGeminiImage = id.startsWith("gemini") && id.includes("image") && methods.includes("generateContent");
        if (isImagen || isGeminiImage) {
          imageModels.push(id);
        }
      }
      pageToken = data.nextPageToken;
    } while (pageToken);
    if (imageModels.length === 0) {
      throw new Error("Google models list contained no image-generation models for this API key");
    }
    imageModels.sort();
    logger4.debug("Discovered Google image-generation models", {
      context: "GoogleImagenProvider.getAvailableModels",
      count: imageModels.length
    });
    return imageModels;
  }
};

// plugins/dist/qtap-plugin-google/index.ts
var logger5 = (0, import_runtime6.createPluginLogger)("qtap-plugin-google");
var metadata = {
  providerName: "GOOGLE",
  displayName: "Google Gemini",
  description: "Google Gemini models including text and image generation via Generative AI API",
  abbreviation: "GGL",
  // Legacy provider names that map to this provider for backward compatibility
  legacyNames: ["GOOGLE_IMAGEN"]
};
var config = {
  requiresApiKey: true,
  requiresBaseUrl: false,
  apiKeyLabel: "Google Generative AI API Key"
};
var capabilities = {
  webSearch: true,
  toolUse: false
};
var attachmentSupport = {
  supportsAttachments: true,
  supportedMimeTypes: ["image/jpeg", "image/png", "image/gif", "image/webp"],
  description: "Images only (JPEG, PNG, GIF, WebP)",
  notes: "Images are supported in Gemini models for vision analysis",
  maxBase64Size: 20 * 1024 * 1024
  // 20MB - Google's API limit for images
};
var messageFormat = {
  supportsNameField: false,
  supportedRoles: []
};
var cheapModels = {
  defaultModel: "gemini-2.5-flash",
  recommendedModels: ["gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-3-flash-preview"]
};
var imageOptionsSchema = {
  groups: [
    {
      title: "Google Image Options",
      fields: [
        {
          key: "aspectRatio",
          label: "Default Aspect Ratio",
          type: "enum",
          default: "1:1",
          helpText: "Default aspect ratio for image generation",
          enumValues: [
            { value: "1:1", label: "Square (1:1)" },
            { value: "16:9", label: "Landscape (16:9)" },
            { value: "9:16", label: "Portrait (9:16)" },
            { value: "4:3", label: "Standard (4:3)" },
            { value: "3:2", label: "Photo (3:2)" }
          ]
        }
      ]
    }
  ]
};
var plugin = (0, import_runtime6.defineProvider)({
  pluginName: "qtap-plugin-google",
  metadata,
  config,
  icon: {
    viewBox: "0 0 24 24",
    paths: [
      { d: "M12 2c0 5.523-4.477 10-10 10 5.523 0 10 4.477 10 10 0-5.523 4.477-10 10-10-5.523 0-10-4.477-10-10z", fill: "currentColor" }
    ]
  },
  provider: () => new GoogleProvider(),
  text: {
    capabilities,
    attachmentSupport,
    messageFormat,
    charsPerToken: 3.8,
    // Google uses SentencePiece tokenizer, slightly more efficient
    cheapModels,
    defaultContextWindow: 1e6,
    /**
     * Live, detailed text-model list (context window, output limit, thinking).
     * Throws on failure so the host does not cache a partial list.
     */
    getModelCatalog: async (apiKey, _baseUrl) => {
      logger5.debug("Fetching Google model catalog", { context: "plugin.getModelCatalog" });
      return fetchGoogleModelCatalog(apiKey);
    },
    /**
     * Static model information, without API calls. Use the live model list
     * for what a key can reach.
     */
    getModelInfo: () => {
      return [
        // Gemini 3 models (latest thinking/reasoning models)
        {
          id: "gemini-3-flash-preview",
          name: "Gemini 3 Flash (Preview)",
          contextWindow: 1e6,
          maxOutputTokens: 8192,
          supportsImages: true,
          supportsTools: true
        },
        {
          id: "gemini-3-pro-preview",
          name: "Gemini 3 Pro (Preview)",
          contextWindow: 1e6,
          maxOutputTokens: 8192,
          supportsImages: true,
          supportsTools: true
        },
        // Gemini 2.5 models
        {
          id: "gemini-2.5-flash",
          name: "Gemini 2.5 Flash",
          contextWindow: 1e6,
          maxOutputTokens: 8192,
          supportsImages: true,
          supportsTools: true
        },
        {
          id: "gemini-2.5-flash-lite",
          name: "Gemini 2.5 Flash Lite",
          contextWindow: 1e6,
          maxOutputTokens: 8192,
          supportsImages: true,
          supportsTools: true
        },
        {
          id: "gemini-2.5-pro",
          name: "Gemini 2.5 Pro",
          contextWindow: 1e6,
          maxOutputTokens: 8192,
          supportsImages: true,
          supportsTools: true
        },
        // Image generation models
        {
          id: "gemini-2.5-flash-image",
          name: "Gemini 2.5 Flash Image",
          contextWindow: 1e6,
          maxOutputTokens: 8192,
          supportsImages: true,
          supportsTools: false
        },
        {
          id: "gemini-3-pro-image-preview",
          name: "Gemini 3 Pro Image (Preview)",
          contextWindow: 65536,
          maxOutputTokens: 32768,
          supportsImages: true,
          supportsTools: false
        }
      ];
    },
    /**
     * Google's function-declaration format; Gemini sometimes writes a tool
     * call out as `<tool_use>` text instead.
     */
    tools: { format: "google", textMarkers: "tool-use" }
  },
  image: {
    createProvider: () => new GoogleImagenProvider(),
    getOptionsSchema: () => imageOptionsSchema,
    /**
     * Static information about Google's image generation models.
     */
    getModels: () => {
      const aspectOrientation = {
        strategy: "aspectRatio",
        portrait: { aspectRatio: "3:4" },
        landscape: { aspectRatio: "16:9" },
        square: { aspectRatio: "1:1" }
      };
      return [
        // Gemini image generation models (use generateContent API)
        {
          id: "gemini-2.5-flash-image",
          name: "Gemini 2.5 Flash Image",
          supportedAspectRatios: [
            "1:1",
            "2:3",
            "3:2",
            "3:4",
            "4:3",
            "4:5",
            "5:4",
            "9:16",
            "16:9",
            "21:9"
          ],
          orientationSupport: aspectOrientation,
          description: "Fast, efficient model for general image generation with text rendering"
        },
        {
          id: "gemini-3-pro-image-preview",
          name: "Gemini 3 Pro Image (Preview)",
          supportedAspectRatios: [
            "1:1",
            "2:3",
            "3:2",
            "3:4",
            "4:3",
            "4:5",
            "5:4",
            "9:16",
            "16:9",
            "21:9"
          ],
          orientationSupport: aspectOrientation,
          description: "Advanced image generation with reasoning, fine-grained creative controls, 2K/4K output, up to 14 reference images"
        }
      ];
    }
  }
});
var qtap_plugin_google_default = plugin;
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  plugin
});
