import { useEffect, useMemo, useRef, useState } from 'react'

interface CsvTableData {
  columns: string[]
  delimiter: string
  rowCount: number
  total: number
  offset: number
  limit: number
  rows: string[][]
  truncated?: boolean
}

interface CsvTableProps {
  path: string
  truncated?: boolean
}

const PAGE_LIMIT = 100

async function readError(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: string }
    return body.error ?? `Request failed with HTTP ${response.status}.`
  } catch {
    return `Request failed with HTTP ${response.status}.`
  }
}

function delimiterLabel(delimiter: string): string {
  if (delimiter === '\t') return 'Tab'
  if (delimiter === ';') return ';'
  if (delimiter === '|') return '|'
  return ','
}

/** Paginated, searchable and sortable CSV/TSV table viewer. */
export function CsvTable({ path, truncated = false }: CsvTableProps) {
  const [searchInput, setSearchInput] = useState('')
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState<{ column: number | null; dir: 'asc' | 'desc' }>({
    column: null,
    dir: 'asc',
  })
  const [offset, setOffset] = useState(0)
  const [data, setData] = useState<CsvTableData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const previousPath = useRef(path)

  useEffect(() => {
    if (previousPath.current === path) return
    previousPath.current = path
    setSearchInput('')
    setSearch('')
    setSort({ column: null, dir: 'asc' })
    setOffset(0)
    setData(null)
  }, [path])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSearch(searchInput.trim())
      setOffset(0)
    }, 220)
    return () => window.clearTimeout(timer)
  }, [searchInput])

  useEffect(() => {
    let active = true
    const controller = new AbortController()
    setLoading(true)
    const params = new URLSearchParams({
      path,
      offset: String(offset),
      limit: String(PAGE_LIMIT),
    })
    if (search) params.set('search', search)
    if (sort.column !== null) {
      params.set('sort', String(sort.column))
      params.set('dir', sort.dir)
    }
    fetch(`/api/files/table?${params.toString()}`, { signal: controller.signal, cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error(await readError(response))
        return (await response.json()) as CsvTableData
      })
      .then((payload) => {
        if (!active) return
        setData(payload)
        setError(null)
        setLoading(false)
        if (payload.offset !== offset) setOffset(payload.offset)
      })
      .catch((loadError: unknown) => {
        if (!active || (loadError as Error).name === 'AbortError') return
        setError(loadError instanceof Error ? loadError.message : String(loadError))
        setLoading(false)
      })
    return () => {
      active = false
      controller.abort()
    }
  }, [path, search, sort.column, sort.dir, offset, reloadToken])

  const toggleSort = (column: number) => {
    setSort((current) =>
      current.column === column
        ? { column, dir: current.dir === 'asc' ? 'desc' : 'asc' }
        : { column, dir: 'asc' },
    )
    setOffset(0)
  }

  const stats = useMemo(() => {
    if (!data) return 'Loading table…'
    const rows = search
      ? `${data.total} matching of ${data.rowCount} rows`
      : `${data.rowCount} rows`
    return `${rows} · ${data.columns.length} columns · delimiter ${delimiterLabel(data.delimiter)}`
  }, [data, search])

  const startRow = data && data.rows.length > 0 ? data.offset + 1 : 0
  const endRow = data ? Math.min(data.offset + data.rows.length, data.total) : 0
  const canPrev = Boolean(data && data.offset > 0)
  const canNext = Boolean(data && data.offset + data.limit < data.total)
  const columnCount = data?.columns.length ?? 0

  return (
    <div className="csv-viewer">
      <div className="csv-toolbar">
        <label className="csv-search">
          <span className="sr-only">Filter rows</span>
          <input
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
            placeholder="Filter rows…"
            spellCheck={false}
            aria-label="Filter table rows"
          />
          {searchInput && (
            <button
              type="button"
              className="csv-search__clear"
              onClick={() => setSearchInput('')}
              aria-label="Clear row filter"
            >
              ×
            </button>
          )}
        </label>
        <span className="csv-stats">{stats}</span>
      </div>

      {(truncated || data?.truncated) && (
        <p className="file-preview-truncated">
          Large table — showing the first 20 MB of rows. Use Raw or Download for the full file.
        </p>
      )}

      {error ? (
        <div className="file-preview-state file-preview-state--error" role="alert">
          <strong>Could not read this table.</strong>
          <span>{error}</span>
          <button type="button" className="csv-retry" onClick={() => setReloadToken((n) => n + 1)}>
            Retry
          </button>
        </div>
      ) : loading && !data ? (
        <p className="file-preview-state">Reading table…</p>
      ) : data && data.columns.length === 0 ? (
        <p className="file-preview-state">This CSV file has no rows.</p>
      ) : data ? (
        <>
          <div className={`csv-scroll${loading ? ' is-loading' : ''}`} aria-busy={loading}>
            <table className="csv-table">
              <thead>
                <tr>
                  <th className="csv-table__index" scope="col">
                    #
                  </th>
                  {data.columns.map((column, columnIndex) => {
                    const active = sort.column === columnIndex
                    return (
                      <th key={`${columnIndex}-${column}`} scope="col">
                        <button
                          type="button"
                          className={`csv-sort${active ? ' is-active' : ''}`}
                          onClick={() => toggleSort(columnIndex)}
                          title={`Sort by ${column}`}
                        >
                          <span>{column}</span>
                          <span className="csv-sort__arrow" aria-hidden="true">
                            {active ? (sort.dir === 'asc' ? '↑' : '↓') : '↕'}
                          </span>
                        </button>
                      </th>
                    )
                  })}
                </tr>
              </thead>
              <tbody>
                {data.rows.length === 0 ? (
                  <tr>
                    <td className="csv-table__empty" colSpan={columnCount + 1}>
                      {search ? `No rows match “${search}”.` : 'No rows.'}
                    </td>
                  </tr>
                ) : (
                  data.rows.map((row, rowIndex) => (
                    <tr key={data.offset + rowIndex}>
                      <td className="csv-table__index">{data.offset + rowIndex + 1}</td>
                      {data.columns.map((_, columnIndex) => {
                        const value = row[columnIndex] ?? ''
                        return (
                          <td key={columnIndex} title={value || undefined}>
                            {value}
                          </td>
                        )
                      })}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <div className="csv-pagination">
            <span className="csv-pagination__range">
              {startRow}–{endRow} of {data.total}
            </span>
            <div className="csv-pagination__buttons">
              <button
                type="button"
                className="csv-page-button"
                disabled={!canPrev || loading}
                onClick={() => setOffset(Math.max(0, data.offset - data.limit))}
              >
                ← Prev
              </button>
              <button
                type="button"
                className="csv-page-button"
                disabled={!canNext || loading}
                onClick={() => setOffset(data.offset + data.limit)}
              >
                Next →
              </button>
            </div>
          </div>
        </>
      ) : null}
    </div>
  )
}
