/**
 * A random UUID for browser code.
 *
 * Browsers define `crypto.randomUUID` only in a secure context (HTTPS or
 * `localhost`). A page loaded over plain HTTP from another device — a phone at
 * `http://192.168.x.x:3000` — has no `randomUUID`, so a bare call throws.
 * `crypto.getRandomValues` exists in every context, so the fallback builds a
 * version 4 id from it.
 *
 * Client code (`app/` outside `app/api/`, `components/`, `hooks/`) calls this,
 * never `crypto.randomUUID()` directly; a grep-test enforces it.
 */
export function clientUuid(): string {
  const c: Crypto | undefined = typeof crypto !== 'undefined' ? crypto : undefined
  if (c && typeof c.randomUUID === 'function') {
    return c.randomUUID()
  }

  const bytes = new Uint8Array(16)
  if (c && typeof c.getRandomValues === 'function') {
    c.getRandomValues(bytes)
  } else {
    for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256)
  }
  // RFC 4122 §4.4: version 4, variant 10xx.
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80

  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
