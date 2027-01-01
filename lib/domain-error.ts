/**
 * A refusal: the rules of the application say no, and the person can be told
 * why. Whoever refuses says once what the answer is, and the API gives it
 * wherever the refusal comes from (`mapRouteError`,
 * `lib/api/middleware/map-error.ts`; docs/developer/features/refactor-5-1-api-layer.md §5.3).
 *
 * Three statuses have a rule:
 *
 *  - **423** is a store that is there and shut: disabled, being converted, or
 *    with its folder away. An archived character's vault is a 409,
 *    but for the document pane, where a 409 says something else (`operator-doc-http.ts`).
 *  - **503** is something that may work again in a moment. A read that failed is
 *    one, and is not a refusal: `lib/database/repository-errors.ts` has it.
 *  - **500** is only for content that was read and is damaged, or a step that
 *    broke after its effect. It has a code and is logged as an error.
 *
 * No imports, so every layer can use it.
 *
 * @module domain-error
 */

/** The statuses a refusal may answer with. */
export type RefusalStatus = 400 | 403 | 404 | 409 | 413 | 422 | 423 | 500 | 502 | 503

export interface Refusal {
  readonly status: RefusalStatus
  /**
   * The answer's stable machine code. `null` only for a refusal older than this
   * class whose answer has none at the top level; a new refusal gives one.
   */
  readonly code: string | null
  /** Machine data a client reads. */
  readonly details?: unknown
  /** The answer's other top-level keys. */
  readonly extra?: Readonly<Record<string, unknown>>
}

export class DomainError extends Error {
  /**
   * What a person reads. The message is the same, unless a class whose message
   * is for the log or for a model sets that afterwards.
   */
  readonly sentence: string

  constructor(sentence: string, readonly refusal: Refusal) {
    super(sentence)
    this.name = 'DomainError'
    this.sentence = sentence
  }
}

/** What was asked for is not there. */
export class NotFoundError extends DomainError {
  /** @param what the thing as a person would name it ("Project") */
  constructor(what: string) {
    super(`${what} not found`, { status: 404, code: 'NOT_FOUND' })
    this.name = 'NotFoundError'
  }
}

/** `(await repos.projects.findById(id)) ?? missing('Project')` */
export function missing(what: string): never {
  throw new NotFoundError(what)
}

/**
 * True for every {@link DomainError}, whichever copy of the module made it: the
 * development server can evaluate this module twice.
 */
export function isDomainError(error: unknown): error is DomainError {
  if (!(error instanceof Error)) return false
  const { sentence, refusal } = error as Partial<DomainError>
  return typeof sentence === 'string' && typeof refusal?.status === 'number'
}
