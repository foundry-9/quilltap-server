/**
 * How a text file is previewed: as Markdown, as highlighted code (and in
 * which language), or as plain text. One copy for both UIs.
 *
 * @module lib/library/text-preview
 */

import type { FileInfo } from '@/lib/library/preview-file'

/**
 * Check if a file is a markdown file
 */
export function isMarkdownFile(file: FileInfo): boolean {
  // Check MIME type
  if (file.mimeType.includes('markdown')) return true
  // Check file extension
  const filename = file.originalFilename.toLowerCase()
  return filename.endsWith('.md') || filename.endsWith('.markdown')
}

/**
 * Get language for syntax highlighting from MIME type
 * Returns Prism-compatible language names
 */
export function getLanguageFromMimeType(mimeType: string): string {
  // Check for specific MIME types first
  const mimeToLanguage: Record<string, string> = {
    'application/json': 'json',
    'application/xml': 'xml',
    'application/javascript': 'javascript',
    'application/typescript': 'typescript',
    'text/javascript': 'javascript',
    'text/typescript': 'typescript',
    'text/html': 'html',
    'text/css': 'css',
    'text/markdown': 'markdown',
    'text/yaml': 'yaml',
    'text/csv': 'csv',
    'text/x-python': 'python',
    'text/x-ruby': 'ruby',
    'text/x-rust': 'rust',
    'text/x-go': 'go',
    'text/x-java': 'java',
    'text/x-kotlin': 'kotlin',
    'text/x-scala': 'scala',
    'text/x-swift': 'swift',
    'text/x-c': 'c',
    'text/x-c++': 'cpp',
    'text/x-csharp': 'csharp',
    'text/x-php': 'php',
    'text/x-perl': 'perl',
    'text/x-r': 'r',
    'text/x-lua': 'lua',
    'text/x-dart': 'dart',
    'text/x-elixir': 'elixir',
    'text/x-erlang': 'erlang',
    'text/x-clojure': 'clojure',
    'text/x-haskell': 'haskell',
    'text/x-ocaml': 'ocaml',
    'text/x-fsharp': 'fsharp',
    'text/x-shellscript': 'bash',
    'text/x-powershell': 'powershell',
    'text/x-batch': 'batch',
    'text/x-sql': 'sql',
    'text/toml': 'toml',
    'text/x-vue': 'markup',
    'text/x-svelte': 'markup',
    'text/x-scss': 'scss',
    'text/x-sass': 'sass',
    'text/x-less': 'less',
    'text/x-graphql': 'graphql',
    'text/x-dockerfile': 'docker',
    'text/x-makefile': 'makefile',
  }

  if (mimeToLanguage[mimeType]) {
    return mimeToLanguage[mimeType]
  }

  // Fallback to checking substrings for partial matches
  if (mimeType.includes('json')) return 'json'
  if (mimeType.includes('javascript')) return 'javascript'
  if (mimeType.includes('typescript')) return 'typescript'
  if (mimeType.includes('html')) return 'html'
  if (mimeType.includes('css')) return 'css'
  if (mimeType.includes('xml')) return 'xml'
  if (mimeType.includes('markdown')) return 'markdown'
  if (mimeType.includes('yaml')) return 'yaml'
  if (mimeType.includes('python')) return 'python'
  if (mimeType.includes('ruby')) return 'ruby'
  if (mimeType.includes('rust')) return 'rust'
  if (mimeType.includes('java')) return 'java'
  if (mimeType.includes('shell')) return 'bash'

  return 'text'
}

/**
 * Check if syntax highlighting should be used for this file
 * (i.e., it's a code file, not plain text or markdown)
 */
export function shouldUseSyntaxHighlighting(mimeType: string, filename: string): boolean {
  // Skip for plain text without code extension
  if (mimeType === 'text/plain') {
    // Check if file has a code-like extension
    const codeExtensions = [
      '.json', '.xml', '.yaml', '.yml', '.toml', '.ini', '.cfg',
      '.sh', '.bash', '.zsh', '.ps1', '.bat', '.cmd',
      '.sql', '.graphql', '.gql',
    ]
    const lowerFilename = filename.toLowerCase()
    return codeExtensions.some(ext => lowerFilename.endsWith(ext))
  }

  // Use highlighting for all code MIME types
  const lang = getLanguageFromMimeType(mimeType)
  return lang !== 'text' && lang !== 'markdown'
}
