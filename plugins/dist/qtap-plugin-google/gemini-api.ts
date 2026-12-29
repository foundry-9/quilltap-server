/**
 * The Gemini API over `fetch`: `generateContent`, `streamGenerateContent`
 * (Server-Sent Events) and `models`, as the chat provider uses them.
 *
 * This replaces `@google/genai` (refactor-4-17-first-party-plugins.md §5.10).
 * What goes on the wire and what comes back are the SDK's (2.32.0) for every
 * request this plugin makes, held by the recorded exchanges of
 * `google-stream-parity.test.ts`:
 *
 * - The request body is built as the SDK built it from the provider's
 *   `{ model, contents, config }`: the content and part fields it kept, the
 *   system instruction as a user-role content, the generation settings under
 *   `generationConfig`, and each function declaration's parameters rewritten
 *   by {@link toGeminiSchema} (the SDK's `processJsonSchema`).
 * - Headers: JSON, the Quilltap User-Agent, the key in `x-goog-api-key`, and
 *   `X-Server-Timeout` (whole seconds) whenever the call has a time limit.
 * - A response keeps the fields the SDK kept (a citation list is renamed
 *   `citations`), carries the response headers as `sdkHttpResponse`, and
 *   offers the SDK's `text` and `functionCalls` getters, which a JSON round
 *   trip leaves out.
 * - An HTTP error throws an `ApiError` with the status and the error body as
 *   JSON for its message; an error event in the stream throws
 *   `got status: <status>. <event>`; a stream cut inside an event throws
 *   `Incomplete JSON segment at the end`.
 *
 * - Automatic continuation, on as in the SDK: a generation Gemini stops at
 *   its per-request limit (`finishReason: 'CONTINUATION'` with a
 *   `continuationToken`) is asked again with the token and joined
 *   (`gemini-continuation.ts`). Each request is bounded afresh by the call's
 *   signal and carries its `X-Server-Timeout`.
 */

import {
  SSE_INCOMPLETE_EVENT,
  callBudgetMs,
  callSignal,
  getQuilltapUserAgent,
  readServerSentEvents,
  type CallKind,
} from '@quilltap/plugin-sdk/runtime';
import { continuationTokenOf, mergeContinuationResponses, StreamContinuation } from './gemini-continuation';
import { GeminiApiError, GeminiResponse } from './gemini-response';

export { GeminiApiError, GeminiResponse } from './gemini-response';

/** The Gemini API (Google AI Studio keys), version `v1beta`. */
export const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta';

type Json = Record<string, any>;

/** What the provider passes for a generation, as it passed it to the SDK. */
export interface GenerateContentConfig {
  safetySettings: Array<{ category: string; threshold: string }>;
  temperature: number;
  maxOutputTokens: number;
  topP: number;
  systemInstruction?: string;
  tools?: Json[];
  stopSequences?: string[];
  thinkingConfig?: Json;
}

export interface GenerateContentCall {
  apiKey: string;
  model: string;
  contents: Json[];
  config: GenerateContentConfig;
  /**
   * Makes the signal that bounds one request's whole exchange, the body
   * included; called afresh for each request of a resumed generation, as the
   * SDK armed its timeout per request. None: unbounded.
   */
  makeSignal?: () => AbortSignal | undefined;
  /** The same limit, sent to the server as `X-Server-Timeout` on every request. */
  timeoutMs?: number;
}

/** A model as the model list gives it. */
export interface GeminiModel {
  name?: string;
  supportedActions?: string[];
}

// ---------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------

/** `value[key]` when `value` is an object, else `undefined`. */
function field(value: unknown, key: string): any {
  return typeof value === 'object' && value !== null ? (value as Json)[key] : undefined;
}

/** Copy the named fields that hold a value (`null` and `undefined` are left out). */
function copyFields(from: unknown, keys: readonly string[], to: Json = {}): Json {
  for (const key of keys) {
    const value = field(from, key);
    if (value != null) to[key] = value;
  }
  return to;
}

function candidateFromWire(wire: unknown): Json {
  const candidate: Json = {};
  copyFields(wire, ['content'], candidate);
  const citationMetadata = field(wire, 'citationMetadata');
  if (citationMetadata != null) {
    const citations = field(citationMetadata, 'citationSources');
    candidate.citationMetadata = citations != null ? { citations } : {};
  }
  copyFields(
    wire,
    ['tokenCount', 'finishReason', 'finishMessage', 'groundingMetadata', 'avgLogprobs', 'index', 'logprobsResult', 'safetyRatings', 'urlContextMetadata', 'continuationToken'],
    candidate
  );
  return candidate;
}

/** A wire response with the fields the SDK kept, in its order. */
function responseFromWire(wire: unknown): GeminiResponse {
  const shaped: Json = {};
  copyFields(wire, ['sdkHttpResponse'], shaped);
  const candidates = field(wire, 'candidates');
  if (candidates != null) {
    shaped.candidates = Array.isArray(candidates) ? candidates.map(candidateFromWire) : candidates;
  }
  copyFields(wire, ['modelVersion', 'promptFeedback', 'responseId', 'usageMetadata', 'modelStatus'], shaped);
  return Object.assign(new GeminiResponse(), shaped);
}

function headerRecord(response: Response): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [name, value] of response.headers.entries()) headers[name] = value;
  return headers;
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

const SCHEMA_TYPES = ['TYPE_UNSPECIFIED', 'STRING', 'NUMBER', 'INTEGER', 'BOOLEAN', 'ARRAY', 'OBJECT', 'NULL'];

function schemaType(name: string): string {
  const upper = name.toUpperCase();
  return SCHEMA_TYPES.includes(upper) ? upper : 'TYPE_UNSPECIFIED';
}

/**
 * A function declaration's parameters as Gemini takes them: the SDK's
 * `processJsonSchema`, applied to every declaration's `parameters`. Types are
 * upper-cased (unknown ones become `TYPE_UNSPECIFIED`); a list of types
 * becomes `anyOf` (a lower-case `'null'` among them makes it `nullable`); a
 * two-way `anyOf` with a `null` branch becomes the other branch, `nullable`;
 * `additionalProperties` is dropped; `items`, `anyOf` and `properties` are
 * rewritten in turn; everything else is kept as it is.
 *
 * @throws Error when a schema has both `type` and `anyOf`, or `type: 'null'` alone
 */
export function toGeminiSchema(input: Json): Json {
  let schema = input;
  const out: Json = {};
  if (schema.type && schema.anyOf) {
    throw new Error('type and anyOf cannot be both populated.');
  }
  const anyOf = schema.anyOf;
  if (anyOf != null && anyOf.length == 2) {
    if (anyOf[0].type === 'null') {
      out.nullable = true;
      schema = anyOf[1];
    } else if (anyOf[1].type === 'null') {
      out.nullable = true;
      schema = anyOf[0];
    }
  }
  if (schema.type instanceof Array) {
    const types = schema.type as string[];
    if (types.includes('null')) out.nullable = true;
    const nonNull = types.filter((type) => type !== 'null');
    if (nonNull.length === 1) {
      out.type = schemaType(nonNull[0]);
    } else {
      out.anyOf = nonNull.map((type) => ({ type: schemaType(type) }));
    }
  }
  for (const [name, value] of Object.entries(schema)) {
    if (value == null) continue;
    if (name === 'type') {
      if (value === 'null') {
        throw new Error('type: null can not be the only possible type for the field.');
      }
      if (value instanceof Array) continue;
      out.type = schemaType(value as string);
    } else if (name === 'items') {
      out.items = toGeminiSchema(value as Json);
    } else if (name === 'anyOf') {
      const branches: Json[] = [];
      for (const branch of value as Json[]) {
        if (branch.type == 'null') {
          out.nullable = true;
          continue;
        }
        branches.push(toGeminiSchema(branch));
      }
      out.anyOf = branches;
    } else if (name === 'properties') {
      const properties: Json = {};
      for (const [key, property] of Object.entries(value as Json)) properties[key] = toGeminiSchema(property as Json);
      out.properties = properties;
    } else if (name !== 'additionalProperties') {
      out[name] = value;
    }
  }
  return out;
}

function partToWire(part: Json): Json {
  const wire: Json = {};
  const functionCall = part.functionCall;
  if (functionCall != null) wire.functionCall = copyFields(functionCall, ['args', 'id', 'name']);
  copyFields(part, ['functionResponse', 'inlineData', 'text', 'thought', 'thoughtSignature'], wire);
  return wire;
}

function contentToWire(content: Json): Json {
  const wire: Json = {};
  if (content.parts != null) wire.parts = Array.isArray(content.parts) ? content.parts.map(partToWire) : content.parts;
  if (content.role != null) wire.role = content.role;
  return wire;
}

function toolToWire(tool: Json): Json {
  const wire: Json = {};
  if (tool.functionDeclarations != null) {
    wire.functionDeclarations = (tool.functionDeclarations as Json[]).map((declaration) =>
      declaration.parameters ? { ...declaration, parameters: toGeminiSchema(declaration.parameters) } : declaration
    );
  }
  if (tool.googleSearch != null) wire.googleSearch = {};
  return wire;
}

/** `models/<model>`, refusing a name that would leave the model path. */
function modelPath(model: string): string {
  if (!model || typeof model !== 'string') {
    throw new Error('model is required and must be a string');
  }
  if (model.includes('..') || model.includes('?') || model.includes('&')) {
    throw new Error('invalid model parameter');
  }
  return model.startsWith('models/') || model.startsWith('tunedModels/') ? model : `models/${model}`;
}

/**
 * The URL path and body of a generation, as the SDK built them.
 *
 * @throws Error when the model name is missing or unsafe, or there is nothing to send
 */
export function buildGenerateContentRequest(
  model: string,
  contents: Json[],
  config: GenerateContentConfig,
  continuationToken?: string
): { path: string; body: Json } {
  const path = modelPath(model);
  if (!Array.isArray(contents) || contents.length === 0) {
    throw new Error('contents are required');
  }
  const body: Json = { contents: contents.map(contentToWire) };
  if (config.systemInstruction != null) {
    body.systemInstruction = contentToWire({ role: 'user', parts: [{ text: config.systemInstruction }] });
  }
  body.safetySettings = config.safetySettings.map((setting) => copyFields(setting, ['category', 'threshold']));
  if (config.tools != null) body.tools = config.tools.map(toolToWire);
  if (continuationToken != null) body.continuationToken = continuationToken;
  body.generationConfig = copyFields(config, ['temperature', 'topP', 'maxOutputTokens', 'stopSequences', 'thinkingConfig']);
  return { path, body };
}

function requestHeaders(apiKey: string, timeoutMs?: number): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    'User-Agent': getQuilltapUserAgent(),
    ...(timeoutMs && timeoutMs > 0 ? { 'X-Server-Timeout': String(Math.ceil(timeoutMs / 1000)) } : {}),
    'x-goog-api-key': apiKey,
  };
}

/** Throw the SDK's `ApiError` for an HTTP error status. */
async function throwIfNotOk(response: Response): Promise<void> {
  if (response.ok) return;
  const status = response.status;
  const errorBody = response.headers.get('content-type')?.includes('application/json')
    ? await response.json()
    : { error: { message: await response.text(), code: response.status, status: response.statusText } };
  const message = JSON.stringify(errorBody);
  if (status >= 400 && status < 600) {
    throw new GeminiApiError(message, status);
  }
  throw new Error(message);
}

/** Throw when a streamed event is Gemini's error object (a numeric 4xx or 5xx `code`). */
function throwIfErrorEvent(data: string): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return;
  }
  const error = field(parsed, 'error');
  if (typeof error !== 'object' || error === null) return;
  const code = (error as Json).code;
  if (typeof code === 'number' && code >= 400 && code < 600) {
    throw new GeminiApiError(`got status: ${(error as Json).status}. ${JSON.stringify(parsed)}`, code);
  }
}

// ---------------------------------------------------------------------------
// Calls
// ---------------------------------------------------------------------------

/** One request: the fetch, bounded afresh by the call's signal, and its HTTP status checked. */
async function sendRequest(call: GenerateContentCall, method: 'generateContent' | 'streamGenerateContent', continuationToken?: string): Promise<Response> {
  const { path, body } = buildGenerateContentRequest(call.model, call.contents, call.config, continuationToken);
  const url = method === 'generateContent' ? `${GEMINI_API_BASE}/${path}:generateContent` : `${GEMINI_API_BASE}/${path}:streamGenerateContent?alt=sse`;
  const signal = call.makeSignal?.();
  const response = await fetch(url, {
    method: 'POST',
    headers: requestHeaders(call.apiKey, call.timeoutMs),
    body: JSON.stringify(body),
    signal,
  });
  await throwIfNotOk(response);
  return response;
}

/**
 * `models/<model>:generateContent`: one answer. A generation stopped at
 * Gemini's per-request limit is asked again with its continuation token until
 * it finishes, and the answers are merged (`gemini-continuation.ts`); any
 * failure ends the call.
 */
export async function generateContent(call: GenerateContentCall): Promise<GeminiResponse> {
  const responses: GeminiResponse[] = [];
  let continuationToken: string | undefined;
  while (responses.length === 0 || continuationToken) {
    const response = await sendRequest(call, 'generateContent', continuationToken);
    const json = await response.json();
    json.sdkHttpResponse = { headers: headerRecord(response) };
    const answer = responseFromWire(json);
    responses.push(answer);
    continuationToken = continuationTokenOf(answer);
  }
  return mergeContinuationResponses(responses);
}

/**
 * `models/<model>:streamGenerateContent?alt=sse`: resolves once the server
 * has accepted the first request (an HTTP error rejects here), then yields
 * each streamed chunk. A generation stopped at Gemini's per-request limit, or
 * cut off after a checkpoint, is resumed by further requests whose chunks
 * follow on (`StreamContinuation`).
 */
export async function streamGenerateContent(call: GenerateContentCall): Promise<AsyncGenerator<GeminiResponse>> {
  const state = new StreamContinuation();
  state.startHop();
  const first = readGenerateContentStream(await sendRequest(call, 'streamGenerateContent'));
  return (async function* () {
    let openHop = async (): Promise<AsyncGenerator<GeminiResponse>> => first;
    for (;;) {
      let hopError: { error: unknown } | undefined;
      try {
        for await (const chunk of await openHop()) {
          yield state.observe(chunk);
        }
      } catch (error) {
        hopError = { error };
      }
      if (!state.endHop(hopError)) return;
      const token = state.startHop();
      openHop = async () => readGenerateContentStream(await sendRequest(call, 'streamGenerateContent', token));
    }
  })();
}

/** One request's streamed chunks, each carrying that response's headers. */
async function* readGenerateContentStream(response: Response): AsyncGenerator<GeminiResponse> {
  const headers = headerRecord(response);
  try {
    for await (const event of readServerSentEvents(response.body)) {
      throwIfErrorEvent(event.data);
      const chunk = responseFromWire(JSON.parse(event.data));
      chunk.sdkHttpResponse = { headers: { ...headers } };
      yield chunk;
    }
  } catch (error) {
    if ((error as { code?: unknown })?.code === SSE_INCOMPLETE_EVENT) {
      throw new Error('Incomplete JSON segment at the end');
    }
    throw error;
  }
}

/** One page of `GET models`: its models and the token of the next page, if any. */
async function fetchModelsPage(
  apiKey: string,
  call: CallKind,
  pageToken?: string
): Promise<{ models: GeminiModel[]; nextPageToken?: string }> {
  const url = new URL(`${GEMINI_API_BASE}/models`);
  if (pageToken != null) url.searchParams.append('pageToken', pageToken);
  const response = await fetch(url.toString(), {
    method: 'GET',
    headers: requestHeaders(apiKey, callBudgetMs(call)),
    signal: callSignal(call),
  });
  await throwIfNotOk(response);
  const json = await response.json();
  let models: unknown = [];
  for (const key of ['models', 'tunedModels', 'publisherModels']) {
    if (typeof json === 'object' && json !== null && key in json) {
      models = json[key];
      break;
    }
  }
  const page: { models: GeminiModel[]; nextPageToken?: string } = {
    models: Array.isArray(models)
      ? models.map((model) => {
          const listed: GeminiModel = {};
          const name = field(model, 'name');
          if (name != null) listed.name = name;
          const actions = field(model, 'supportedGenerationMethods');
          if (actions != null) listed.supportedActions = actions;
          return listed;
        })
      : (models as GeminiModel[]),
  };
  const next = field(json, 'nextPageToken');
  if (next != null) page.nextPageToken = next;
  return page;
}

/**
 * Prove a key by loading the first page of the model list; throws when that
 * fails.
 */
export async function checkKeyWithModelList(apiKey: string): Promise<void> {
  await fetchModelsPage(apiKey, 'keyCheck');
}

/**
 * Every model on every page of the model list, each page bounded by the
 * `modelList` budget. As the SDK's pager did, a page with a next-page token is
 * followed even when it is empty, and an empty page after it yields one
 * `undefined`.
 */
export async function* listModels(apiKey: string): AsyncGenerator<GeminiModel> {
  let page = await fetchModelsPage(apiKey, 'modelList');
  let index = 0;
  for (;;) {
    if (index >= page.models.length) {
      if (page.nextPageToken === undefined) return;
      page = await fetchModelsPage(apiKey, 'modelList', page.nextPageToken);
      index = 0;
    }
    yield page.models[index++];
  }
}
