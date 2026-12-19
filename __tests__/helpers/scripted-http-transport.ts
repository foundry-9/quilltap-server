/**
 * A stand-in for `node:http` / `node:https` `request`, for tests that run the
 * host's real `safeFetch` (`lib/net/safe-fetch.ts`) without a network.
 *
 * Each request is answered by the test's `route(url)`, and recorded with the
 * addresses the request's pinned `lookup` hands back, so a test can see that
 * a connection goes only where the address check looked.
 *
 * Use with `jest.mock('node:https', () => require('<path>/scripted-http-transport').transportModule)`
 * (and the same for `node:http`), and mock `node:dns` to decide what a name
 * resolves to.
 */

import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'

/** One scripted answer. */
export interface ScriptedAnswer {
  status: number
  statusText?: string
  headers?: Record<string, string>
  body?: string | Buffer
}

/** One request as the transport saw it. */
export interface ScriptedRequest {
  url: string
  method: string
  headers: Record<string, string>
  body: string
  /** What the request's `lookup` answered: the only addresses it may reach. */
  addresses: Array<{ address: string; family: number }>
}

interface RequestOptions {
  protocol: string
  hostname: string
  port?: string
  path: string
  method: string
  headers: Record<string, string>
  lookup?: (
    hostname: string,
    opts: { all?: boolean },
    cb: (err: Error | null, addresses: Array<{ address: string; family: number }>) => void,
  ) => void
}

const state: {
  route: (url: string) => ScriptedAnswer
  requests: ScriptedRequest[]
} = {
  route: () => ({ status: 200, body: '' }),
  requests: [],
}

/** Answer every request with `route(url)` from now on, and forget earlier requests. */
export function scriptTransport(route: (url: string) => ScriptedAnswer): void {
  state.route = route
  state.requests = []
}

/** Every request since the last `scriptTransport`. */
export function scriptedRequests(): readonly ScriptedRequest[] {
  return state.requests
}

function request(options: RequestOptions, callback: (res: Readable) => void): EventEmitter {
  const req = new EventEmitter() as EventEmitter & {
    write(chunk: string | Buffer): void
    end(): void
    destroy(): void
  }
  let body = ''
  req.write = (chunk) => {
    body += chunk.toString()
  }
  req.destroy = () => {}
  req.end = () => {
    const host = options.hostname.includes(':') ? `[${options.hostname}]` : options.hostname
    const url = `${options.protocol}//${host}${options.port ? `:${options.port}` : ''}${options.path}`
    // A socket connects only once its lookup has answered, and the pinned
    // lookup answers on a later turn of the event loop, as real DNS does.
    const connect = (addresses: Array<{ address: string; family: number }>) => {
      state.requests.push({ url, method: options.method, headers: { ...options.headers }, body, addresses })

      const answer = state.route(url)
      const chunks = answer.body === undefined ? [] : [Buffer.from(answer.body)]
      const res = Readable.from(chunks) as Readable & {
        statusCode: number
        statusMessage: string
        headers: Record<string, string>
      }
      res.statusCode = answer.status
      res.statusMessage = answer.statusText ?? ''
      res.headers = Object.fromEntries(Object.entries(answer.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]))
      callback(res)
    }
    setImmediate(() => {
      if (options.lookup) {
        options.lookup(options.hostname, { all: true }, (_err, found) => connect(found))
      } else {
        connect([])
      }
    })
  }
  return req
}

/** The module shape `safeFetch` imports (`import https from 'node:https'`). */
export const transportModule = { request }
