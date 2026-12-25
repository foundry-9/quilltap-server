/**
 * The parsed URL of a request, once.
 *
 * Handlers take a web-standard `Request`, which carries its URL as a string.
 * This is the one place it is parsed: the result is cached on a `WeakMap`
 * keyed by the request, so the wrappers, the action dispatcher and the
 * handler all see the same `URL` object. A pure helper, so it logs nothing.
 *
 * @module api/request-url
 */

const parsed = new WeakMap<Request, URL>();

/** The request's URL as a `URL`, parsed on first use and cached for the request's life. */
export function requestUrl(request: Request): URL {
  let url = parsed.get(request);
  if (url === undefined) {
    url = new URL(request.url);
    parsed.set(request, url);
  }
  return url;
}
