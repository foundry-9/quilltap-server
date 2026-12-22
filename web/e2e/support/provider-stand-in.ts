/**
 * The provider stand-in: a local HTTP server that speaks enough of the OpenAI
 * chat API for Quilltap's "OpenAI-Compatible" provider to list its models and
 * take a chat turn from it, streaming or not. The end-to-end harness starts
 * one per instance, so no spec reaches a real provider or the network.
 *
 *   GET  <baseUrl>/models             the models in `models`
 *   POST <baseUrl>/chat/completions   one reply: a JSON body, or server-sent
 *                                     events when the request says `stream: true`
 *
 * Any other request answers 404 and is recorded like the rest, so a spec can
 * see what the server asked for.
 *
 * What it says is `reply`: a string, or a function of the request's body. The
 * default repeats the last user message, so a reply can be told from the
 * message that asked for it without a spec setting anything.
 *
 * Node built-ins only.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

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

export type StandInReply = string | ((body: StandInChatBody) => string);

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

  /** Every request received since the start or the last `reset()`, oldest first. */
  readonly requests: StandInRequest[] = [];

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

  /** Forget the requests and go back to the default reply. */
  reset(): void {
    this.requests.length = 0;
    this.reply = echoReply;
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
    if (method === 'POST' && path === '/v1/chat/completions') {
      if (!body) {
        sendJson(response, 400, { error: { message: 'The stand-in needs a JSON body.', type: 'invalid_request_error' } });
        return;
      }
      const text = typeof this.reply === 'function' ? this.reply(body) : this.reply;
      if (body.stream) this.sendStream(response, body, text);
      else this.sendWhole(response, body, text);
      return;
    }
    sendJson(response, 404, { error: { message: `The stand-in has no ${method} ${path}.`, type: 'invalid_request_error' } });
  }

  private usageFor(body: StandInChatBody, text: string) {
    const prompt = (body.messages ?? []).reduce((sum, message) => sum + messageText(message).split(/\s+/).filter(Boolean).length, 0);
    const completion = text.split(/\s+/).filter(Boolean).length;
    return { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion };
  }

  private sendWhole(response: ServerResponse, body: StandInChatBody, text: string): void {
    sendJson(response, 200, {
      id: 'chatcmpl-stand-in',
      object: 'chat.completion',
      created: 0,
      model: body.model ?? this.models[0],
      choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
      usage: this.usageFor(body, text),
    });
  }

  private sendStream(response: ServerResponse, body: StandInChatBody, text: string): void {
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
    for (const piece of piecesOf(text)) send(chunk({ content: piece }, null));
    send(chunk({}, 'stop'));
    if (body.stream_options?.include_usage) {
      send({ ...chunk({}, null), choices: [], usage: this.usageFor(body, text) });
    }
    send('[DONE]');
    response.end();
  }
}
