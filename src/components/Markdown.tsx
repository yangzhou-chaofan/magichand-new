import { useMemo } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkBreaks from 'remark-breaks'
import remarkGfm from 'remark-gfm'
import { fileLinkPath, fileRawUrl } from '../lib/file-links'

interface MarkdownProps {
  source: string
  className?: string
  /** When provided, local file links open in the app instead of a new tab. */
  onOpenFile?: (path: string) => void
}

export function Markdown({ source, className, onOpenFile }: MarkdownProps) {
  const components = useMemo<Components>(
    () => ({
      a: ({ href, children }) => {
        const filePath = fileLinkPath(href)
        if (filePath) {
          return (
            <a
              href={fileRawUrl(filePath)}
              target="_blank"
              rel="noreferrer noopener"
              onClick={(event) => {
                if (!onOpenFile) return
                if (
                  event.button !== 0 ||
                  event.metaKey ||
                  event.ctrlKey ||
                  event.shiftKey ||
                  event.altKey
                ) {
                  return
                }
                event.preventDefault()
                onOpenFile(filePath)
              }}
            >
              {children}
            </a>
          )
        }
        return (
          <a href={href} target="_blank" rel="noreferrer noopener">
            {children}
          </a>
        )
      },
    }),
    [onOpenFile],
  )

  return (
    <div className={`markdown${className ? ` ${className}` : ''}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkBreaks]}
        components={components}
        skipHtml
      >
        {source}
      </ReactMarkdown>
    </div>
  )
}
