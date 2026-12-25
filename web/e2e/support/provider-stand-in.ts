/**
 * The provider stand-in: a local HTTP server that speaks enough of the OpenAI
 * chat API for Quilltap's "OpenAI-Compatible" provider to list its models and
 * take a chat turn from it, streaming or not, and enough of the Images,
 * Embeddings and Moderations APIs for the "OpenAI" provider to paint a picture,
 * embed a text and pass one as harmless (the harness points that provider at it
 * with `OPENAI_BASE_URL`). The end-to-end harness starts one per instance, so
 * no spec reaches a real provider or the network.
 *
 *   GET  <baseUrl>/models             the models in `models`
 *   POST <baseUrl>/chat/completions   one reply: a JSON body, or server-sent
 *                                     events when the request says `stream: true`
 *   POST <baseUrl>/images/generations  `n` pictures as base64, or a refusal
 *   POST <baseUrl>/embeddings         a vector for each text, alike for texts
 *                                     that share words
 *   POST <baseUrl>/moderations        nothing flagged
 *
 * Any other request answers 404 and is recorded like the rest, so a spec can
 * see what the server asked for.
 *
 * What it says is `reply`: a string, or a function of the request's body whose
 * answer may also be an error (`{ status, message }`), or a text whose stream
 * stops part way until a promise settles (`{ text, after, until }`), or one
 * that calls tools (`{ toolCalls }`). The
 * default repeats the last user message, so a reply can be told from the
 * message that asked for it without a spec setting anything. What it paints is
 * `painting`: by default one plain square for each picture asked for.
 *
 * Node built-ins only.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { crc32, deflateSync } from 'node:zlib';

/** The models the stand-in lists. The first is the one the harness gives the ready instance's profile. */
export const STAND_IN_MODELS = ['stand-in-chat', 'stand-in-chat-small'] as const;

/** A chat message as the OpenAI chat API carries it. Content is a string or a list of parts. */
export interface StandInMessage {
  role: string;
  content: string | Array<{ type: string; text?: string }> | null;
}

/** The body of a chat request, as far as the stand-in reads it. */
export interface StandInChatBody {
  model?: string;
  stream?: boolean;
  stream_options?: { include_usage?: boolean };
  messages?: StandInMessage[];
  [key: string]: unknown;
}

/** One request the stand-in received. */
export interface StandInRequest {
  method: string;
  path: string;
  /** The Authorization header, if one was sent. */
  authorization: string | null;
  /** The parsed JSON body, or null when there was none or it was not JSON. */
  body: StandInChatBody | null;
}

/** The body of an image request, as far as the stand-in reads it. */
export interface StandInImageBody {
  model?: string;
  prompt?: string;
  n?: number;
  size?: string;
  quality?: string;
  [key: string]: unknown;
}

/** What an image request is answered with: pictures (PNG bytes), or an error of the API's shape. */
export type StandInPainting = Buffer[] | { status: number; message: string; code?: string };

/** Decides an image request's answer; one that waits keeps the attempt running. */
export type StandInPainter = (body: StandInImageBody) => StandInPainting | Promise<StandInPainting>;

/** A square PNG of one colour. */
export function plainPicture([red, green, blue]: readonly [number, number, number], side = 64): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const typed = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const check = Buffer.alloc(4);
    check.writeUInt32BE(crc32(typed));
    return Buffer.concat([length, typed, check]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(side, 0);
  header.writeUInt32BE(side, 4);
  header.set([8, 2, 0, 0, 0], 8); // eight bits a channel, RGB
  const row = Buffer.concat([Buffer.from([0]), ...Array.from({ length: side }, () => Buffer.from([red, green, blue]))]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: side }, () => row)))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const PICTURE_COLOURS = [[38, 70, 83], [42, 157, 143], [233, 196, 106], [231, 111, 81]] as const;

/** The default painting: `n` plain squares, no two beside each other alike. */
export function plainPictures(body: StandInImageBody): Buffer[] {
  return Array.from({ length: body.n ?? 1 }, (_, index) => plainPicture(PICTURE_COLOURS[index % PICTURE_COLOURS.length]));
}

/** The length of a vector when the request asks for none in particular: `text-embedding-3-small`'s. */
const EMBEDDING_LENGTH = 1536;

/** A unit vector made of the text's words, so the same text always gets the same one. */
export function wordVector(text: string, length = EMBEDDING_LENGTH): number[] {
  const vector = new Array<number>(length).fill(0);
  for (const word of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? ['']) vector[crc32(word) % length] += 1;
  const size = Math.hypot(...vector);
  return vector.map((value) => value / size);
}

/** What the moderation answer names; none is ever flagged. */
const MODERATION_CATEGORIES = ['harassment', 'hate', 'self-harm', 'sexual', 'violence'] as const;

/** A refusal of a chat request, in the API's error shape. */
export interface StandInRefusal {
  status: number;
  message: string;
  code?: string;
}

/** A reply that stops after `after` words and goes on when `until` settles, so a spec can act in the middle of it. */
export interface StandInHeldReply {
  text: string;
  after: number;
  until: Promise<void>;
}

/** A reply that calls tools, after any words. The server runs them and asks again with their results. */
export interface StandInToolCalls {
  toolCalls: Array<{ name: string; arguments: Record<string, unknown> }>;
  text?: string;
}

export type StandInAnswer = string | StandInRefusal | StandInHeldReply | StandInToolCalls;

export type StandInReply = string | ((body: StandInChatBody) => StandInAnswer);

/** The text of a message, whichever of the API's two content forms it uses. */
export function messageText(message: StandInMessage | undefined): string {
  if (!message || message.content === null) return '';
  if (typeof message.content === 'string') return message.content;
  return message.content.map((part) => part.text ?? '').join('');
}

/** The default reply: the last user message, named as heard. */
export function echoReply(body: StandInChatBody): string {
  const lastUser = [...(body.messages ?? [])].reverse().find((message) => message.role === 'user');
  return `The stand-in heard: ${messageText(lastUser) || '(nothing)'}`;
}

/** A reply cut into the pieces a stream sends: words, each with the space before it. */
function piecesOf(text: string): string[] {
  return text.match(/\s*\S+|\s+$/g) ?? [text];
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  response.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) });
  response.end(text);
}

export class ProviderStandIn {
  /** What the next chat requests are answered with. */
  reply: StandInReply = echoReply;

  /** What the next image requests are answered with. */
  painting: StandInPainter = plainPictures;

  /** Every request received since the start or the last `reset()`, oldest first. */
  readonly requests: StandInRequest[] = [];

  private callCount = 0;

  private constructor(
    private readonly server: Server,
    /** The address a connection profile is given: `http://127.0.0.1:<port>/v1`. */
    readonly baseUrl: string,
    readonly models: readonly string[],
  ) {}

  /** Start one on a port the system picks, on the loopback address only. */
  static async start(models: readonly string[] = STAND_IN_MODELS): Promise<ProviderStandIn> {
    const server = createServer();
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const { port } = server.address() as AddressInfo;
    const standIn = new ProviderStandIn(server, `http://127.0.0.1:${port}/v1`, models);
    server.on('request', (request, response) => {
      standIn.answer(request, response).catch((error: unknown) => {
        if (!response.headersSent) sendJson(response, 500, { error: { message: String(error) } });
        else response.end();
      });
    });
    return standIn;
  }

  /** The chat requests among `requests`. */
  get chatRequests(): StandInChatBody[] {
    return this.requests.flatMap((request) =>
      request.method === 'POST' && request.path === '/v1/chat/completions' && request.body ? [request.body] : [],
    );
  }

  /** The image requests among `requests`. */
  get imageRequests(): StandInImageBody[] {
    return this.requests.flatMap((request) =>
      request.method === 'POST' && request.path === '/v1/images/generations' && request.body
        ? [request.body as StandInImageBody]
        : [],
    );
  }

  /** Forget the requests and go back to the default reply and painting. */
  reset(): void {
    this.requests.length = 0;
    this.reply = echoReply;
    this.painting = plainPictures;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private async answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const path = new URL(request.url ?? '/', this.baseUrl).pathname;
    const method = request.method ?? 'GET';
    const raw = await readBody(request);
    let body: StandInChatBody | null = null;
    try {
      body = raw ? (JSON.parse(raw) as StandInChatBody) : null;
    } catch {
      body = null;
    }
    this.requests.push({ method, path, authorization: request.headers.authorization ?? null, body });

    if (method === 'GET' && path === '/v1/models') {
      sendJson(response, 200, {
        object: 'list',
        data: this.models.map((id) => ({ id, object: 'model', created: 0, owned_by: 'stand-in' })),
      });
      return;
    }
    // An Ollama server with nothing pulled: enough for its address to be accepted.
    if (method === 'GET' && path === '/api/tags') {
      sendJson(response, 200, { models: [] });
      return;
    }
    if (method === 'POST' && path === '/v1/chat/completions') {
      if (!body) {
        sendJson(response, 400, { error: { message: 'The stand-in needs a JSON body.', type: 'invalid_request_error' } });
        return;
      }
      const answer = typeof this.reply === 'function' ? this.reply(body) : this.reply;
      if (typeof answer === 'object' && 'status' in answer) {
        const { status, message, code } = answer;
        sendJson(response, status, { error: { message, type: 'invalid_request_error', code: code ?? null } });
        return;
      }
      const text = typeof answer === 'string' ? answer : (answer.text ?? '');
      const calls = typeof answer === 'object' && 'toolCalls' in answer ? this.callsOf(answer) : [];
      const held = typeof answer === 'object' && 'until' in answer ? answer : null;
      if (body.stream) await this.sendStream(response, body, text, held, calls);
      else this.sendWhole(response, body, text, calls);
      return;
    }
    if (method === 'POST' && path === '/v1/images/generations') {
      const painted = await this.painting((body ?? {}) as StandInImageBody);
      if (Array.isArray(painted)) {
        sendJson(response, 200, { created: 0, data: painted.map((bytes) => ({ b64_json: bytes.toString('base64') })) });
      } else {
        const { status, message, code } = painted;
        sendJson(response, status, { error: { message, type: 'invalid_request_error', code: code ?? null } });
      }
      return;
    }
    if (method === 'POST' && path === '/v1/embeddings') {
      const { input, dimensions, model } = (body ?? {}) as { input?: string | string[]; dimensions?: number; model?: string };
      const data = [input ?? ''].flat().map((text, index) => ({ object: 'embedding', index, embedding: wordVector(text, dimensions) }));
      sendJson(response, 200, { object: 'list', model, data, usage: { prompt_tokens: data.length, total_tokens: data.length } });
      return;
    }
    if (method === 'POST' && path === '/v1/moderations') {
      const each = (value: unknown) => Object.fromEntries(MODERATION_CATEGORIES.map((category) => [category, value]));
      sendJson(response, 200, {
        id: 'modr-stand-in',
        model: 'stand-in-moderation',
        results: [{ flagged: false, categories: each(false), category_scores: each(0) }],
      });
      return;
    }
    sendJson(response, 404, { error: { message: `The stand-in has no ${method} ${path}.`, type: 'invalid_request_error' } });
  }

  private usageFor(body: StandInChatBody, text: string) {
    const prompt = (body.messages ?? []).reduce((sum, message) => sum + messageText(message).split(/\s+/).filter(Boolean).length, 0);
    const completion = text.split(/\s+/).filter(Boolean).length;
    return { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion };
  }

  private callsOf({ toolCalls }: StandInToolCalls) {
    return toolCalls.map((call, index) => ({
      index,
      id: `call-${++this.callCount}`,
      type: 'function',
      function: { name: call.name, arguments: JSON.stringify(call.arguments) },
    }));
  }

  private sendWhole(response: ServerResponse, body: StandInChatBody, text: string, calls: ReturnType<ProviderStandIn['callsOf']>): void {
    sendJson(response, 200, {
      id: 'chatcmpl-stand-in',
      object: 'chat.completion',
      created: 0,
      model: body.model ?? this.models[0],
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: text, ...(calls.length > 0 && { tool_calls: calls }) },
          finish_reason: calls.length > 0 ? 'tool_calls' : 'stop',
        },
      ],
      usage: this.usageFor(body, text),
    });
  }

  private async sendStream(
    response: ServerResponse,
    body: StandInChatBody,
    text: string,
    held: StandInHeldReply | null,
    calls: ReturnType<ProviderStandIn['callsOf']>,
  ): Promise<void> {
    const chunk = (delta: Record<string, unknown>, finishReason: string | null) => ({
      id: 'chatcmpl-stand-in',
      object: 'chat.completion.chunk',
      created: 0,
      model: body.model ?? this.models[0],
      choices: [{ index: 0, delta, finish_reason: finishReason }],
    });
    const send = (data: unknown) => response.write(`data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`);

    response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    send(chunk({ role: 'assistant', content: '' }, null));
    const pieces = piecesOf(text);
    for (const [index, piece] of pieces.entries()) {
      // The one who asked may hang up during the wait (a stopped turn); then there is nobody to finish it for.
      if (held && index === held.after) {
        await Promise.race([held.until, new Promise((gone) => response.once('close', gone))]);
        if (response.destroyed) return;
      }
      send(chunk({ content: piece }, null));
    }
    if (calls.length > 0) send(chunk({ tool_calls: calls }, null));
    send(chunk({}, calls.length > 0 ? 'tool_calls' : 'stop'));
    if (body.stream_options?.include_usage) {
      send({ ...chunk({}, null), choices: [], usage: this.usageFor(body, text) });
    }
    send('[DONE]');
    response.end();
  }
}
