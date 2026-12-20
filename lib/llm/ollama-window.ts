/**
 * The window an Ollama profile gets when it states none, learned from the
 * server (#778).
 *
 * Ollama loads a model with the `num_ctx` a request names, and with its own
 * default when the request names none. Quilltap budgets against the window it
 * believes is loaded, so the two must be one number. A profile that states a
 * window (an explicit `num_ctx`, or Max Context) settles it. For one that
 * states none, Quilltap used to ask for a fixed 8,192
 * ({@link OLLAMA_UNSTATED_CONTEXT_WINDOW}), which overrode a server started
 * with a larger default (`OLLAMA_CONTEXT_LENGTH`) and a Modelfile's own
 * `num_ctx` without a word. Now it asks the server:
 *
 *   1. a `num_ctx` in the model's Modelfile (`POST /api/show`);
 *   2. else the server's own default: the model is loaded with no options and
 *      the window it got is read (`GET /api/ps`). A model already loaded is
 *      loaded this way too, because its window is whatever the request that
 *      loaded it asked for (an earlier Quilltap request under another Max
 *      Context, another profile, another client), not the default (#783).
 *      Ollama reloads a model whose window differs from the one a request
 *      asks for, and leaves one that already matches alone; the request that
 *      follows needed the model loaded anyway;
 *   3. never less than 8,192, the window Quilltap asked for before (a server
 *      default of 4,096 holds little more than a character), and never more
 *      than the model's own maximum.
 *
 * **One number, two readers.** {@link ollamaUnstatedWindow} is read by
 * `resolveContextWindow` for every budget; {@link fillOllamaNumCtx} runs at
 * the provider door (`withOutputCeiling`) and puts the same figure on every
 * request that carries no `num_ctx`. The door learns before it sends, so the
 * figure a budget read earlier can only have been the smaller, unlearned one:
 * a request is never budgeted for more than is loaded.
 *
 * What was learned is kept for the life of the process and looked at again
 * after {@link OLLAMA_WINDOW_TTL_MS}. While the model is loaded, what was
 * learned stands: Quilltap's own requests keep it loaded at the learned
 * figure, and a window another client loaded it with says nothing about the
 * default. When the model is found unloaded, the default is read afresh on
 * the next load, so a server restarted with another default is noticed. A
 * window resting on the 8,192 floor is kept, since reading it again would
 * load the model twice. A look (`load: false`, the profile form) loads
 * nothing, so with nothing learned it reports nothing.
 * When the server cannot be asked, the request goes out as it did before,
 * asking for 8,192.
 *
 * @module llm/ollama-window
 */

import { logger } from '@/lib/logger'
import { createCache } from '@/lib/utils/cache'
import { createSingleFlight } from '@/lib/utils/single-flight'
import { getErrorMessage } from '@/lib/error-utils'
import { rewriteLocalhostUrl } from '@/lib/host-rewrite'

/**
 * The window an Ollama profile gets when it states none and its server has
 * not been asked, and the least it is given once it has. Ollama's own default
 * is often 4,096, which holds little more than a character; a table figure
 * such as 131,072 would have the server set aside memory the machine may not
 * have.
 */
export const OLLAMA_UNSTATED_CONTEXT_WINDOW = 8192

/** How long a learned window stands before the server is asked again. */
export const OLLAMA_WINDOW_TTL_MS = 2 * 60 * 1000
/** How long an unreachable server is left alone. */
export const OLLAMA_WINDOW_RETRY_MS = 60 * 1000
/** The longest a metadata read (`/api/show`, `/api/ps`) may take. */
export const OLLAMA_LOOKUP_TIMEOUT_MS = 5000
/** The longest the load before the first read may take; a model can be many gigabytes. */
export const OLLAMA_LOAD_TIMEOUT_MS = 3 * 60 * 1000

/** Where a learned window came from. */
export type OllamaWindowSource =
  /** A `num_ctx` in the model's Modelfile. */
  | 'modelfile'
  /** The server's default: the window the model got when Quilltap loaded it with no options. */
  | 'loaded'
  /** The server's figure was below 8,192 (or it gave none), so 8,192 is asked for. */
  | 'floor'

export interface LearnedOllamaWindow {
  window: number
  source: OllamaWindowSource
  /** What the server itself said, before the floor and the model's maximum were applied. */
  serverFigure: number | null
  /** The model's maximum context, when `/api/show` gave it. */
  modelMaximum: number | null
  checkedAt: number
}

/** The most servers-and-models remembered. */
const MAX_REMEMBERED = 200

/**
 * What was last learned, kept until it is learned again: a figure two minutes
 * old is still a better budget than the 8,192 guess.
 */
const standingWindows = createCache<LearnedOllamaWindow>('llm.ollamaWindow.standing', { maxEntries: MAX_REMEMBERED })
/**
 * While an entry lives here the server is not asked again: 'asked' after an
 * answer, 'unreachable' after a failure.
 */
const settled = createCache<'asked' | 'unreachable'>('llm.ollamaWindow.settled', {
  maxEntries: MAX_REMEMBERED,
  ttlMs: (state) => (state === 'asked' ? OLLAMA_WINDOW_TTL_MS : OLLAMA_WINDOW_RETRY_MS),
})
const lookups = createSingleFlight<LearnedOllamaWindow | null>('llm.ollamaWindow')

const DEFAULT_BASE_URL = 'http://localhost:11434'

/**
 * One spelling of a server's address for both readers: a budget holds the
 * profile's own base URL, and the door the one the registry has already
 * turned towards the host from inside Docker (`rewriteLocalhostUrl`, which
 * leaves an address it has turned alone). No address is the plugin's default.
 */
function normalizeBaseUrl(baseUrl: string | null | undefined): string {
  return (baseUrl ? rewriteLocalhostUrl(baseUrl) : DEFAULT_BASE_URL).replace(/\/+$/, '')
}

function keyFor(baseUrl: string | null | undefined, modelName: string): string {
  return `${normalizeBaseUrl(baseUrl)}|${modelName.toLowerCase()}`
}

/** `name` and `name:latest` are one model to Ollama. */
function sameModel(a: string, b: string): boolean {
  const full = (name: string) => (name.includes(':') ? name : `${name}:latest`).toLowerCase()
  return full(a) === full(b)
}

/** Forget everything learned (tests, and after a plugin reload). */
export function clearOllamaWindowCache(): void {
  standingWindows.clear()
  settled.clear()
  lookups.clear()
}

/** What has been learned for a server and model, if anything (never asks). */
export function peekLearnedOllamaWindow(
  baseUrl: string | null | undefined,
  modelName: string,
): LearnedOllamaWindow | null {
  return standingWindows.peek(keyFor(baseUrl, modelName)) ?? null
}

/**
 * The window of an Ollama profile that states none: what was learned from
 * its server, else `lookedUp` capped at 8,192. Synchronous, for budgets.
 */
export function ollamaUnstatedWindow(
  baseUrl: string | null | undefined,
  modelName: string,
  lookedUp: number,
): number {
  return peekLearnedOllamaWindow(baseUrl, modelName)?.window ?? Math.min(lookedUp, OLLAMA_UNSTATED_CONTEXT_WINDOW)
}

async function fetchJson(url: string, init: RequestInit, timeoutMs: number): Promise<unknown> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) })
  if (!response.ok) throw new Error(`${new URL(url).pathname} answered ${response.status}`)
  return response.json()
}

const positive = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : null

/** A Modelfile's `num_ctx` and the model's maximum context, from `/api/show`. */
async function readModelFacts(baseUrl: string, modelName: string): Promise<{ modelfile: number | null; maximum: number | null }> {
  const data = await fetchJson(`${baseUrl}/api/show`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: modelName }),
  }, OLLAMA_LOOKUP_TIMEOUT_MS) as { parameters?: unknown; model_info?: Record<string, unknown> }

  let modelfile: number | null = null
  if (typeof data.parameters === 'string') {
    const match = /^\s*num_ctx\s+(\d+)\s*$/m.exec(data.parameters)
    if (match) modelfile = positive(Number(match[1]))
  }
  let maximum: number | null = null
  for (const [key, value] of Object.entries(data.model_info ?? {})) {
    if (key.endsWith('.context_length')) maximum = positive(value) ?? maximum
  }
  return { modelfile, maximum }
}

/** The window the server has the model loaded with, or null when it is not loaded (or the server does not say). */
async function readLoadedWindow(baseUrl: string, modelName: string): Promise<{ loaded: boolean; window: number | null }> {
  const data = await fetchJson(`${baseUrl}/api/ps`, { method: 'GET' }, OLLAMA_LOOKUP_TIMEOUT_MS) as {
    models?: Array<{ name?: string; model?: string; context_length?: unknown }>
  }
  const running = (data.models ?? []).find(m => sameModel(m.name ?? m.model ?? '', modelName))
  return running ? { loaded: true, window: positive(running.context_length) } : { loaded: false, window: null }
}

/** Load the model with no options, so the server applies its own default window. */
async function loadWithServerDefaults(baseUrl: string, modelName: string): Promise<void> {
  await fetchJson(`${baseUrl}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: modelName, stream: false }),
  }, OLLAMA_LOAD_TIMEOUT_MS)
}

function settle(serverFigure: number | null, source: 'modelfile' | 'loaded', maximum: number | null): LearnedOllamaWindow {
  const floored = Math.max(serverFigure ?? 0, OLLAMA_UNSTATED_CONTEXT_WINDOW)
  const window = maximum ? Math.min(floored, maximum) : floored
  return {
    window,
    source: serverFigure !== null && serverFigure >= OLLAMA_UNSTATED_CONTEXT_WINDOW ? source : 'floor',
    serverFigure,
    modelMaximum: maximum,
    checkedAt: Date.now(),
  }
}

async function learn(
  baseUrl: string,
  modelName: string,
  standing: LearnedOllamaWindow | null,
  mayLoad: boolean,
): Promise<LearnedOllamaWindow | null> {
  const { modelfile, maximum } = await readModelFacts(baseUrl, modelName)
  if (modelfile !== null) return settle(modelfile, 'modelfile', maximum)

  // A standing figure read from the server's default (not a Modelfile that
  // has since lost its num_ctx) is kept while it cannot be read again
  // honestly.
  const fromDefault = standing && standing.source !== 'modelfile' ? standing : null
  if (fromDefault) {
    const running = await readLoadedWindow(baseUrl, modelName)
    // Loaded: its window is what the loading request asked for (Quilltap's
    // own carry the learned figure), so it says nothing new about the
    // default (#783). Resting on the floor: reading the default again would
    // load the model once for the reading and once for the floor. A look
    // loads nothing.
    if (running.loaded || fromDefault.source === 'floor' || !mayLoad) {
      logger.debug('[OllamaWindow] Keeping the learned window', {
        baseUrl,
        modelName,
        window: fromDefault.window,
        source: fromDefault.source,
        loaded: running.loaded,
        loadedWindow: running.window,
      })
      return { ...fromDefault, modelMaximum: maximum ?? fromDefault.modelMaximum, checkedAt: Date.now() }
    }
  } else if (!mayLoad) {
    // A look with nothing learned: a loaded model's window may be another
    // request's, and finding the default would mean loading it.
    return null
  }

  logger.info('[OllamaWindow] Loading the model with the server defaults to read its window', { baseUrl, modelName })
  await loadWithServerDefaults(baseUrl, modelName)
  const running = await readLoadedWindow(baseUrl, modelName)
  // A server too old to report the loaded window gives nothing to go on.
  return settle(running.window, 'loaded', maximum)
}

/**
 * Learn (or look again at) the window of an Ollama profile that states none.
 * Asks the server at most once every two minutes for each
 * server and model, concurrent callers sharing one asking. Never throws: when
 * the server cannot be asked, what was learned before stands, else null.
 *
 * `load: false` only looks: a model that is not loaded is left unloaded, and
 * what was learned before (or nothing) is returned.
 */
export async function ensureOllamaWindow(
  baseUrl: string | null | undefined,
  modelName: string,
  options: { load?: boolean } = {},
): Promise<LearnedOllamaWindow | null> {
  const mayLoad = options.load !== false
  const url = normalizeBaseUrl(baseUrl)
  const key = keyFor(url, modelName)
  if (settled.peek(key)) return standingWindows.peek(key) ?? null

  // A look and a learn are different askings: one may load the model.
  return lookups.run(`${key}|${mayLoad ? 'learn' : 'look'}`, async () => {
    const standing = standingWindows.peek(key) ?? null
    try {
      const learned = await learn(url, modelName, standing, mayLoad)
      // A look that found nothing leaves the next request to learn.
      if (learned) {
        standingWindows.set(key, learned)
        settled.set(key, 'asked')
      } else if (mayLoad) {
        standingWindows.delete(key)
      }
      if ((learned || standing) && (!standing || standing.window !== learned?.window || standing.source !== learned?.source)) {
        logger.info('[OllamaWindow] Learned the context window from the server', {
          baseUrl: url,
          modelName,
          window: learned?.window ?? null,
          source: learned?.source ?? null,
          serverFigure: learned?.serverFigure ?? null,
          modelMaximum: learned?.modelMaximum ?? null,
          was: standing?.window ?? null,
        })
      } else {
        logger.debug('[OllamaWindow] Context window unchanged', { baseUrl: url, modelName, window: learned?.window ?? null, source: learned?.source ?? null })
      }
      return learned
    } catch (error) {
      logger.warn('[OllamaWindow] Could not ask the server for its context window; keeping what is known', {
        baseUrl: url,
        modelName,
        known: standing?.window ?? null,
        error: getErrorMessage(error),
      })
      settled.set(key, 'unreachable')
      return standing
    }
  })
}

/**
 * The provider door's part: an Ollama request that carries no `num_ctx` is
 * given the learned window (or 8,192 when the server could not be asked), so
 * the window loaded is the window budgeted. A request that names one (an
 * explicit `num_ctx`, or the profile's Max Context) is left alone.
 */
export async function fillOllamaNumCtx<P extends { model: string; profileParameters?: Record<string, unknown> }>(
  baseUrl: string | null | undefined,
  params: P,
): Promise<P> {
  if (params.profileParameters?.num_ctx != null) return params
  const learned = await ensureOllamaWindow(baseUrl, params.model)
  const numCtx = learned?.window ?? OLLAMA_UNSTATED_CONTEXT_WINDOW
  logger.debug('[OllamaWindow] Request names no window; asking for the learned one', {
    model: params.model,
    numCtx,
    source: learned?.source ?? 'unlearned',
  })
  return { ...params, profileParameters: { ...(params.profileParameters ?? {}), num_ctx: numCtx } }
}
