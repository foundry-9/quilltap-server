/**
 * One `Content-Disposition` builder (#165).
 *
 * A hand-built `filename="${name}"` breaks on a `"` in the name and throws on
 * any character above U+00FF (a header value must be a ByteString), which the
 * surrounding catch turns into a 500. `buildContentDisposition`
 * (`lib/api/content-disposition.ts`) quotes, escapes and adds the RFC 5987
 * `filename*` form; every route that names a download calls it.
 */

import { defineFence } from '../../../helpers/fence'

defineFence({
  name: 'Content-Disposition headers',
  door: 'buildContentDisposition (lib/api/content-disposition.ts)',
  roots: ['server', 'lib'],
  sees: ['lib/api/content-disposition.ts', 'server/main.ts'],
  find: /(?:attachment|inline);\s*filename=/,
  catches: [
    "headers.set('Content-Disposition', `attachment; filename=\"${name}\"`)",
    "const header = 'inline; filename=' + name",
  ],
  passes: ["headers.set('Content-Disposition', buildContentDisposition(name))"],
})
