/**
 * An input a read function takes either as it is or as a function read inside
 * the query's options, so a signal read there re-runs the query (the Angular
 * form of a hook argument that changes between renders).
 *
 * Only for values that are never themselves functions (options objects, ids,
 * filters).
 */
export type Reactive<T> = T | (() => T);

/** The current value of a {@link Reactive} input. */
export function readReactive<T>(input: Reactive<T>): T {
  return typeof input === 'function' ? (input as () => T)() : input;
}
