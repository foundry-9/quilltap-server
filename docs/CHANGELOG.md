# Quilltap Changelog

## Recent Changes

### 4.21-dev

#### Features

- Diagram files are documents (#768). A `.svg`, `.mmd`/`.mermaid` or `.dot`/`.gv` file in a document store is a text document: the `doc_*` text tools create, read, edit, grep, copy, move and delete it in both kinds of store, and `doc_open_document` opens and creates it. Diagram files are never chunked or embedded; `doc_grep` reads them. The heading and front matter tools refuse them.
- Document Mode edits a diagram file with its drawing above a source textarea; the Scriptorium's viewer draws it. Both go through the existing diagram renderers, and SVG through `sanitize-svg.ts`.
- A Markdown image whose target is a diagram file at a `qtap://` address or an `http(s)` URL renders as the diagram, in the Salon and in Markdown previews. The source comes from the new `POST /api/v1/documents?action=read-diagram-source`, which reads a `qtap://` target as the operator and fetches a URL through `safeFetch` (1 MB cap).
- The diagram-drawing instruction tells `canDrawDiagrams` characters about diagram files.
- A Markdown document can show a diagram file from its own store by a relative path (#769): `![](flow.mmd)`, `![](./flow.mmd)` and `![](../diagrams/flow.svg)` are resolved against the folder of the document that holds them, in the Scriptorium's Markdown preview and Document Mode's Read view. `read-diagram-source` takes the document with the link (`document: { scope, mountPoint, filePath }`), joins the path through `resolveInside` so it cannot leave the store, and reads it through the same reader as a `qtap://` link. A link that climbs out of the store, or names nothing, shows as its text. Relative links in Salon messages are unchanged, since a message has no folder to resolve against.

#### Changes

- One list of text file types (`lib/mount-index/text-file-types.ts`) now backs `isTextFile`, `detectNativeText`, the scanner's `detectFileType`, the blob text extraction list and the preview kinds. Database-backed stores now keep every text kind a filesystem store accepts (YAML, XML, HTML, CSS, CSV, TOML, code files and the rest) as documents, stored as `txt`. A filesystem store with no include patterns now indexes those kinds too.
- A standalone `.svg` is a text document when it is UTF-8 XML of at most 1 MB (`svgFitsAsTextDocument`); otherwise it stays a blob. The migration `convert-svg-blobs-to-documents-v1` converts existing `.svg` blobs in database stores by the same test, keeping each link's id, caption and path.

#### Docs

- Moved the 4.20.0 changelog section to `docs/changes/CHANGELOG_V4.20.md`.
