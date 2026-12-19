'use client'

/**
 * FilePreviewText Component
 *
 * Renders a text file in the preview modal with syntax highlighting.
 * Markdown files (.md) are rendered with full markdown formatting.
 * Code files are syntax highlighted using react-syntax-highlighter.
 * Supports wikilinks [[File]] and [[File#Header]] with navigation, and draws
 * diagram fences (both through MarkdownDocumentView).
 */

import { useEffect, useCallback, useRef } from 'react'
import { useCopyToClipboard } from '@/hooks/useCopyToClipboard'
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter'
import { oneDark } from 'react-syntax-highlighter/dist/cjs/styles/prism'
import { FileInfo } from '../types'
import MarkdownDocumentView from './MarkdownDocumentView'

interface FilePreviewTextProps {
  /** The file being previewed */
  file: FileInfo
  /** The text content to display */
  content: string | null
  /** Whether content is loading */
  isLoading: boolean
  /** Error message if loading failed */
  error: string | null
  /** All files in the current view (for wikilink navigation) */
  files?: FileInfo[]
  /** Called when navigating to a different file via wikilink */
  onNavigate?: (file: FileInfo, heading?: string) => void
  /** Optional heading to scroll to after content loads */
  targetHeading?: string
}

/**
 * Check if a file is a markdown file
 */
function isMarkdownFile(file: FileInfo): boolean {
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
function getLanguageFromMimeType(mimeType: string): string {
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
function shouldUseSyntaxHighlighting(mimeType: string, filename: string): boolean {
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

/**
 * Copy button component for text preview
 */
interface CopyButtonProps {
  content: string
  className?: string
}

function CopyButton({ content, className = '' }: CopyButtonProps) {
  const { copied, copy } = useCopyToClipboard()

  const handleCopy = useCallback(() => {
    void copy(content)
  }, [copy, content])

  return (
    <button
      type="button"
      onClick={handleCopy}
      className={`qt-copy-button ${copied ? 'qt-copy-button-success' : ''} ${className}`}
      title={copied ? 'Copied!' : 'Copy to clipboard'}
      aria-label={copied ? 'Copied to clipboard' : 'Copy to clipboard'}
    >
      <span className="qt-copy-button-icon">{copied ? '✓' : '📋'}</span>
      <span className="qt-copy-button-text">{copied ? 'Copied!' : 'Copy'}</span>
    </button>
  )
}

export default function FilePreviewText({
  file,
  content,
  isLoading,
  error,
  files = [],
  onNavigate,
  targetHeading,
}: Readonly<FilePreviewTextProps>) {
  // Ref for scroll container
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const language = getLanguageFromMimeType(file.mimeType)
  const isMarkdown = isMarkdownFile(file)
  const useHighlighting = shouldUseSyntaxHighlighting(file.mimeType, file.originalFilename)

  useEffect(() => {
    // Text renderer mounted
  }, [file.id, language, useHighlighting, content?.length, isMarkdown])

  // Scroll to heading or top when file/heading changes
  useEffect(() => {
    if (!scrollContainerRef.current || isLoading) return

    // Small delay to ensure content is rendered
    const timeoutId = setTimeout(() => {
      if (!scrollContainerRef.current) return

      if (targetHeading) {
        // Try to find the heading element
        // Headings in markdown are rendered with id attributes based on their text
        // Convert heading text to slug format (lowercase, spaces to hyphens)
        const headingSlug = targetHeading.toLowerCase().replace(/\s+/g, '-').replace(/[^\w-]/g, '')
        const headingElement = scrollContainerRef.current.querySelector(`#${CSS.escape(headingSlug)}`)

        if (headingElement) {
          headingElement.scrollIntoView({ behavior: 'smooth', block: 'start' })
        } else {
          // Fallback: try to find heading by text content
          const headings = scrollContainerRef.current.querySelectorAll('h1, h2, h3, h4, h5, h6')
          for (const h of headings) {
            if (h.textContent?.toLowerCase().includes(targetHeading.toLowerCase())) {
              h.scrollIntoView({ behavior: 'smooth', block: 'start' })
              return
            }
          }
          // If still not found, scroll to top
          scrollContainerRef.current.scrollTop = 0
        }
      } else {
        // No heading specified, scroll to top
        scrollContainerRef.current.scrollTop = 0
      }
    }, 50)

    return () => clearTimeout(timeoutId)
  }, [file.id, targetHeading, isLoading])

  if (isLoading) {
    return (
      <div className="qt-file-preview-loading">
        <div className="qt-file-preview-loading-text">Loading file...</div>
      </div>
    )
  }

  if (error) {
    return (
      <div className="qt-file-preview-empty">
        <div className="qt-file-preview-empty-icon">{'\u{1F4C3}'}</div>
        <p>{error}</p>
      </div>
    )
  }

  if (!content) {
    return (
      <div className="qt-file-preview-empty">
        <div className="qt-file-preview-empty-icon">{'\u{1F4C3}'}</div>
        <p>No content available</p>
      </div>
    )
  }

  // Render markdown files with ReactMarkdown
  if (isMarkdown) {
    return (
      <div className="qt-file-preview-text-container">
        <CopyButton content={content} />
        <div ref={scrollContainerRef} className="qt-file-preview-scroll">
          <MarkdownDocumentView
            content={content}
            files={files}
            onNavigate={onNavigate}
            // A store file's relative diagram links are read against it (#769).
            document={file.mountPointId && file.relativePath
              ? { scope: 'document_store', mountPoint: file.mountPointId, filePath: file.relativePath }
              : null}
          />
        </div>
      </div>
    )
  }

  // Render code files with syntax highlighting
  if (useHighlighting) {
    return (
      <div className="qt-file-preview-text-container">
        <CopyButton content={content} />
        <div ref={scrollContainerRef} className="qt-file-preview-scroll">
          <SyntaxHighlighter
            language={language}
            style={oneDark}
            showLineNumbers
            wrapLines
            customStyle={{
              margin: 0,
              borderRadius: 0,
              fontSize: '0.875rem',
              lineHeight: '1.5',
            }}
            lineNumberStyle={{
              minWidth: '3em',
              paddingRight: '1em',
              textAlign: 'right',
              userSelect: 'none',
              opacity: 0.5,
            }}
          >
            {content}
          </SyntaxHighlighter>
        </div>
      </div>
    )
  }

  // Render plain text files without syntax highlighting
  return (
    <div className="qt-file-preview-text-container">
      <CopyButton content={content} />
      <div ref={scrollContainerRef} className="qt-file-preview-scroll">
        <pre className="qt-file-preview-code">
          <code>{content}</code>
        </pre>
      </div>
    </div>
  )
}
