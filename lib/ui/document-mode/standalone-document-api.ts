/**
 * The chat-less document actions (`/api/v1/documents?action=…`), as the
 * standalone document tab calls them. Shared by the React and the Angular
 * app. The raw `Response` is handed back: the save loop branches on a 409
 * (`documentWriteOutcome`, document-saver.ts).
 *
 * @module lib/ui/document-mode/standalone-document-api
 */

import { errorSentence } from '@/lib/api/contract/errors'

import { keepaliveFits } from './document-saver'

const JSON_HEADERS = { 'Content-Type': 'application/json' }

export async function postDocumentsAction(action: string, body: unknown, keepalive = false): Promise<Response> {
  const json = JSON.stringify(body)
  return fetch(`/api/v1/documents?action=${action}`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: json,
    keepalive: keepalive && keepaliveFits(json),
  })
}

/** The failed response's sentence (`errorSentence`), if it carries one. */
export async function responseError(res: Response, fallback: string): Promise<string> {
  try {
    const data = await res.json()
    const sentence = errorSentence(data)
    if (sentence) return sentence
  } catch {
    // Non-JSON body — use the fallback.
  }
  return fallback
}
