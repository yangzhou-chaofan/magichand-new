import { useEffect, useRef, useState } from 'react'
import { fileRawUrl, resolveFileLink } from '../lib/file-links'
import { useModalDismiss } from '../hooks/useModalDismiss'
import { CloseIcon, CollapseIcon, ExpandIcon } from './Icons'
import { CsvTable } from './CsvTable'
import { Markdown } from './Markdown'
import '../file-preview.css'

interface FilePreviewEntry {
  name: string
  path: string
  kind: 'file' | 'directory'
  size: number
  modifiedAt: string
}

interface FilePreviewData {
  path: string
  name: string
  kind: 'directory' | 'markdown' | 'csv' | 'text' | 'image' | 'pdf' | 'binary'
  size: number
  modifiedAt: string
  content?: string
  truncated?: boolean
  entries?: FilePreviewEntry[]
  parent?: string
  table?: { columns: string[]; rowCount: number; delimiter: string; truncated?: boolean }
  rawUrl: string
  downloadUrl: string
}

interface FilePreviewDialogProps {
  path: string
  onClose: () => void
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function fileNameFromPath(path: string): string {
  const parts = path.split('/').filter(Boolean)
  return parts[parts.length - 1] ?? path
}

async function readError(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: string }
    return body.error ?? `Request failed with HTTP ${response.status}.`
  } catch {
    return `Request failed with HTTP ${response.status}.`
  }
}

export function FilePreviewDialog({ path, onClose }: FilePreviewDialogProps) {
  const [fullscreen, setFullscreen] = useState(false)
  const [currentPath, setCurrentPath] = useState(path)
  const [data, setData] = useState<FilePreviewData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [dirFilter, setDirFilter] = useState('')
  const { closing, requestClose } = useModalDismiss(onClose)
  const cardRef = useRef<HTMLDivElement>(null)
  const previousFocus = useRef<HTMLElement | null>(null)

  useEffect(() => {
    setCurrentPath(path)
    setDirFilter('')
  }, [path])

  useEffect(() => {
    let active = true
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    fetch(`/api/files?path=${encodeURIComponent(currentPath)}`, {
      signal: controller.signal,
      cache: 'no-store',
    })
      .then(async (response) => {
        if (!response.ok) throw new Error(await readError(response))
        return (await response.json()) as FilePreviewData
      })
      .then((payload) => {
        if (!active) return
        setData(payload)
        setLoading(false)
      })
      .catch((loadError: unknown) => {
        if (!active || (loadError as Error).name === 'AbortError') return
        setData(null)
        setError(loadError instanceof Error ? loadError.message : String(loadError))
        setLoading(false)
      })
    return () => {
      active = false
      controller.abort()
    }
  }, [currentPath])

  useEffect(() => {
    previousFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    cardRef.current?.focus()
    return () => {
      const target = previousFocus.current
      if (target && document.contains(target)) target.focus({ preventScroll: true })
    }
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopImmediatePropagation()
        if (fullscreen) setFullscreen(false)
        else requestClose()
        return
      }
      if (event.key !== 'Tab') return
      const card = cardRef.current
      if (!card) return
      const focusables = Array.from(
        card.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), iframe, [tabindex="0"]'),
      ).filter((element) => element.getClientRects().length > 0)
      if (focusables.length === 0) return
      const first = focusables[0]
      const last = focusables[focusables.length - 1]
      const current = document.activeElement
      if (event.shiftKey && (current === first || current === card || !card.contains(current))) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && (current === last || !card.contains(current))) {
        event.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [fullscreen, requestClose])

  const title = data?.name ?? fileNameFromPath(currentPath)
  const rawHref = data?.rawUrl ?? fileRawUrl(currentPath)
  const downloadHref = data?.downloadUrl ?? `${fileRawUrl(currentPath)}&download=1`
  const directoryQuery = dirFilter.trim().toLowerCase()
  const directoryEntries = (data?.entries ?? []).filter(
    (entry) => !directoryQuery || entry.name.toLowerCase().includes(directoryQuery),
  )

  return (
    <div className={`file-preview-layer${closing ? ' is-closing' : ''}`}>
      <button
        type="button"
        className="file-preview-catcher"
        aria-label="Close file preview"
        onClick={requestClose}
      />
      <div
        ref={cardRef}
        className={`file-preview-card${fullscreen ? ' is-fullscreen' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="file-preview-title"
        tabIndex={-1}
      >
        <header className="file-preview-card__head">
          <div className="file-preview-card__identity">
            <div className="eyebrow">FILE</div>
            <h2 className="file-preview-card__title" id="file-preview-title">
              {title}
            </h2>
            <div className="file-preview-card__path" title={data?.path ?? currentPath}>
              {data?.path ?? currentPath}
            </div>
            {data && data.kind !== 'directory' && (
              <div className="file-preview-card__meta">
                {formatFileSize(data.size)}
                <span aria-hidden="true">·</span>
                {new Date(data.modifiedAt).toLocaleString()}
              </div>
            )}
          </div>
          <div className="file-preview-card__actions">
            <a className="file-preview-action" href={rawHref} target="_blank" rel="noreferrer noopener">
              Raw
            </a>
            <a className="file-preview-action" href={downloadHref} download>
              Download
            </a>
            <button
              type="button"
              className="icon-button"
              onClick={() => setFullscreen(value => !value)}
              aria-label={fullscreen ? 'Exit fullscreen preview' : 'Fullscreen preview'}
              title={fullscreen ? 'Exit fullscreen' : 'Fullscreen'}
            >
              {fullscreen ? <CollapseIcon size={16} /> : <ExpandIcon size={16} />}
            </button>
            <button
              type="button"
              className="icon-button"
              onClick={requestClose}
              aria-label="Close file preview"
            >
              <CloseIcon size={16} />
            </button>
          </div>
        </header>

        <div
          className={`file-preview-card__body${
            data?.kind === 'csv' ? ' file-preview-card__body--table' : ''
          }`}
        >
          {loading ? (
            <p className="file-preview-state">Reading file…</p>
          ) : error ? (
            <div className="file-preview-state file-preview-state--error" role="alert">
              <strong>Could not open this file.</strong>
              <span>{error}</span>
            </div>
          ) : data?.kind === 'directory' ? (
            data.entries && data.entries.length > 0 ? (
              <>
                <div className="file-preview-dir-tools">
                  {data.parent && (
                    <button
                      type="button"
                      className="file-preview-dir-tool"
                      onClick={() => {
                        setDirFilter('')
                        setCurrentPath(data.parent ?? '')
                      }}
                    >
                      ↑ Parent folder
                    </button>
                  )}
                  {data.entries.length > 8 && (
                    <input
                      className="file-preview-dir-filter"
                      value={dirFilter}
                      onChange={(event) => setDirFilter(event.target.value)}
                      placeholder="Filter files…"
                      aria-label="Filter files in this folder"
                      spellCheck={false}
                    />
                  )}
                </div>
                {directoryEntries.length > 0 ? (
                  <ul className="file-preview-entries">
                    {directoryEntries.map((entry) => (
                      <li key={entry.path}>
                        <button
                          type="button"
                          className="file-preview-entry"
                          onClick={() => {
                            setDirFilter('')
                            setCurrentPath(entry.path)
                          }}
                        >
                          <span className="file-preview-entry__name">
                            {entry.kind === 'directory' ? '▸ ' : ''}
                            {entry.name}
                          </span>
                          <span className="file-preview-entry__meta">
                            {entry.kind === 'directory' ? 'folder' : formatFileSize(entry.size)}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="file-preview-state">No files match “{dirFilter.trim()}”.</p>
                )}
              </>
            ) : (
              <p className="file-preview-state">This folder is empty.</p>
            )
          ) : data?.kind === 'csv' ? (
            <CsvTable path={data.path} truncated={Boolean(data.truncated || data.table?.truncated)} />
          ) : data?.kind === 'markdown' ? (
            <>
              {data.truncated && (
                <p className="file-preview-truncated">Preview is truncated. Use Raw or Download for the full file.</p>
              )}
              <Markdown
                source={data.content ?? ''}
                className="file-preview-markdown"
                onOpenFile={(next) => setCurrentPath(resolveFileLink(data.path, next))}
              />
            </>
          ) : data?.kind === 'text' ? (
            <>
              {data.truncated && (
                <p className="file-preview-truncated">Preview is truncated. Use Raw or Download for the full file.</p>
              )}
              <pre className="file-preview-text">{data.content ?? ''}</pre>
            </>
          ) : data?.kind === 'image' ? (
            <div className="file-preview-image">
              <img src={data.rawUrl} alt={data.name} />
            </div>
          ) : data?.kind === 'pdf' ? (
            <iframe className="file-preview-pdf" src={data.rawUrl} title={data.name} />
          ) : (
            <div className="file-preview-state">
              <strong>No inline preview for this file type.</strong>
              <span>Use Raw or Download to open it.</span>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
