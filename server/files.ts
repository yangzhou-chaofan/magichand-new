import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'

/** Text files larger than this are returned truncated in the preview panel. */
export const FILE_PREVIEW_LIMIT = 256 * 1024
/** CSV/TSV files are parsed up to this size for the table browser. */
export const CSV_PREVIEW_MAX_BYTES = 20 * 1024 * 1024
export const CSV_DEFAULT_LIMIT = 100
export const CSV_MAX_LIMIT = 500
const MAX_DIRECTORY_ENTRIES = 500
const BINARY_SNIFF_BYTES = 8192

const MARKDOWN_EXTENSIONS = new Set(['.md', '.markdown'])
const CSV_EXTENSIONS = new Set(['.csv', '.tsv', '.tab'])
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.avif'])
const PDF_EXTENSIONS = new Set(['.pdf'])
const TEXT_EXTENSIONS = new Set([
  '.txt',
  '.text',
  '.csv',
  '.tsv',
  '.json',
  '.jsonl',
  '.ndjson',
  '.log',
  '.yml',
  '.yaml',
  '.toml',
  '.ini',
  '.cfg',
  '.conf',
  '.env',
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.css',
  '.scss',
  '.less',
  '.html',
  '.htm',
  '.xml',
  '.svg',
  '.sh',
  '.bash',
  '.zsh',
  '.fish',
  '.py',
  '.rb',
  '.go',
  '.rs',
  '.java',
  '.kt',
  '.swift',
  '.c',
  '.h',
  '.cc',
  '.cpp',
  '.hpp',
  '.cs',
  '.php',
  '.sql',
  '.graphql',
  '.gql',
  '.vue',
  '.svelte',
  '.diff',
  '.patch',
])

export type FilePreviewKind = 'directory' | 'markdown' | 'csv' | 'text' | 'image' | 'pdf' | 'binary'

export interface FilePreviewEntry {
  name: string
  path: string
  kind: 'file' | 'directory'
  size: number
  modifiedAt: string
}

export interface FilePreview {
  path: string
  name: string
  kind: FilePreviewKind
  size: number
  modifiedAt: string
  content?: string
  truncated?: boolean
  entries?: FilePreviewEntry[]
  /** Set for directories when the parent folder is still inside an allowed root. */
  parent?: string
  /** Metadata for CSV/TSV table previews. */
  table?: CsvTablePreview
  rawUrl: string
  downloadUrl: string
}

export interface CsvTablePreview {
  columns: string[]
  rowCount: number
  delimiter: string
  truncated?: boolean
}

export interface CsvTablePage extends CsvTablePreview {
  /** Rows after search filtering (before pagination). */
  total: number
  offset: number
  limit: number
  rows: string[][]
}

export type ResolvedFile =
  | { status: 'ok'; logicalPath: string; realPath: string }
  | { status: 'forbidden' }
  | { status: 'missing' }

function isInside(root: string, target: string): boolean {
  return target === root || target.startsWith(root + path.sep)
}

/**
 * Directories a preview may read from. The app's own workspace is always
 * allowed; inside a Cohub-style sandbox the shared `/workspace` root is added
 * because agents link files as `/workspace/<path>` even when the server runs
 * from a nested project directory. `MAGICHAND_FILE_ROOTS` can add more roots
 * (`:` separated on POSIX, `;` on Windows).
 */
export function defaultFileRoots(workdir: string, envValue = process.env.MAGICHAND_FILE_ROOTS): string[] {
  const roots: string[] = [path.resolve(workdir)]
  const sandboxRoot = path.resolve('/workspace')
  if (isInside(sandboxRoot, path.resolve(workdir))) roots.push(sandboxRoot)
  if (envValue) {
    for (const part of envValue.split(path.delimiter)) {
      const trimmed = part.trim()
      if (trimmed) roots.push(path.resolve(trimmed))
    }
  }
  return [...new Set(roots)]
}

/**
 * Resolve a link or query path to a readable file inside one of the allowed
 * roots. Absolute paths (such as `/workspace/foo.md`) are accepted directly;
 * project-root-relative links (`docs/guide.md` or `/docs/guide.md`) are tried
 * against each root. Symlinks are only followed while their target stays
 * inside an allowed root.
 */
export function resolveWorkspaceFile(raw: string, roots: string[]): ResolvedFile {
  const trimmed = typeof raw === 'string' ? raw.trim() : ''
  if (!trimmed || trimmed.includes('\0')) return { status: 'missing' }
  const normalizedRoots = [...new Set(roots.map((root) => path.resolve(root)))]
  const realRoots = normalizedRoots.map((root) => {
    try {
      return fs.realpathSync(root)
    } catch {
      return root
    }
  })

  const candidates: string[] = []
  const addCandidate = (candidate: string) => {
    const resolved = path.resolve(candidate)
    if (!normalizedRoots.some((root) => isInside(root, resolved))) return
    if (!candidates.includes(resolved)) candidates.push(resolved)
  }

  if (path.isAbsolute(trimmed)) {
    addCandidate(trimmed)
    const stripped = trimmed.replace(/^[/\\]+/, '')
    if (stripped) {
      for (const root of normalizedRoots) addCandidate(path.join(root, stripped))
    }
  } else {
    for (const root of normalizedRoots) addCandidate(path.join(root, trimmed))
  }
  if (candidates.length === 0) return { status: 'forbidden' }

  for (const candidate of candidates) {
    try {
      const real = fs.realpathSync(candidate)
      if (!realRoots.some((root) => isInside(root, real))) continue
      return { status: 'ok', logicalPath: candidate, realPath: real }
    } catch {
      // Try the next root before deciding the file is missing.
    }
  }
  return { status: 'missing' }
}

export function fileKindFor(filePath: string): FilePreviewKind {
  const extension = path.extname(filePath).toLowerCase()
  if (MARKDOWN_EXTENSIONS.has(extension)) return 'markdown'
  if (CSV_EXTENSIONS.has(extension)) return 'csv'
  if (IMAGE_EXTENSIONS.has(extension)) return 'image'
  if (PDF_EXTENSIONS.has(extension)) return 'pdf'
  const base = path.basename(filePath).toLowerCase()
  if (TEXT_EXTENSIONS.has(extension) || base.startsWith('.env') || base === 'dockerfile' || base === 'makefile') {
    return 'text'
  }
  return 'binary'
}

async function looksBinary(filePath: string): Promise<boolean> {
  const handle = await fsp.open(filePath, 'r')
  try {
    const buffer = Buffer.alloc(BINARY_SNIFF_BYTES)
    const { bytesRead } = await handle.read(buffer, 0, BINARY_SNIFF_BYTES, 0)
    const sample = buffer.subarray(0, bytesRead)
    if (sample.includes(0)) return true
    let printable = 0
    for (const byte of sample) {
      if (byte === 9 || byte === 10 || byte === 13 || (byte >= 32 && byte < 127) || byte >= 128) {
        printable += 1
      }
    }
    return bytesRead > 0 && printable / bytesRead < 0.75
  } finally {
    await handle.close()
  }
}

function rawUrlFor(filePath: string, download = false): string {
  const query = `path=${encodeURIComponent(filePath)}${download ? '&download=1' : ''}`
  return `/api/files/raw?${query}`
}

function countOutsideQuotes(line: string, delimiter: string): number {
  let count = 0
  let quoted = false
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]
    if (char === '"') {
      if (quoted && line[index + 1] === '"') index += 1
      else quoted = !quoted
    } else if (char === delimiter && !quoted) {
      count += 1
    }
  }
  return count
}

/** Pick the delimiter that gives the most consistent columns in the first rows. */
export function detectCsvDelimiter(text: string): string {
  const lines = text
    .replace(/^\ufeff/, '')
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .slice(0, 24)
  let best = ','
  let bestScore = -1
  for (const delimiter of [',', '\t', ';', '|']) {
    const counts = lines.map((line) => countOutsideQuotes(line, delimiter))
    const nonZero = counts.filter((count) => count > 0)
    if (nonZero.length === 0) continue
    const frequencies = new Map<number, number>()
    for (const count of counts) frequencies.set(count, (frequencies.get(count) ?? 0) + 1)
    const mode = [...frequencies.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]
    const score = (mode?.[0] ?? 0) * 100 + (mode?.[1] ?? 0) * 10 + nonZero.length
    if (score > bestScore) {
      best = delimiter
      bestScore = score
    }
  }
  return best
}

export interface ParsedDelimited {
  delimiter: string
  rows: string[][]
}

/** RFC 4180-style CSV/TSV parser with BOM, quoted commas, escaped quotes and multiline cells. */
export function parseDelimited(text: string, forcedDelimiter?: string): ParsedDelimited {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  const delimiter = forcedDelimiter ?? detectCsvDelimiter(source)
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  const pushRow = () => {
    row.push(field)
    field = ''
    if (row.length > 1 || row[0] !== '') rows.push(row)
    row = []
  }
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]
    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') {
          field += '"'
          index += 1
        } else {
          quoted = false
        }
      } else {
        field += char
      }
      continue
    }
    if (char === '"' && field === '') {
      quoted = true
    } else if (char === delimiter) {
      row.push(field)
      field = ''
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[index + 1] === '\n') index += 1
      pushRow()
    } else {
      field += char
    }
  }
  if (quoted || field !== '' || row.length > 0) {
    row.push(field)
    if (row.length > 1 || row[0] !== '') rows.push(row)
  }
  return { delimiter, rows }
}

interface CachedCsvTable {
  mtimeMs: number
  size: number
  columns: string[]
  rows: string[][]
  delimiter: string
  truncated: boolean
}

const csvTableCache = new Map<string, CachedCsvTable>()
const CSV_CACHE_LIMIT = 6

async function readCsvSource(filePath: string, stat: fs.Stats): Promise<{ text: string; truncated: boolean }> {
  if (stat.size <= CSV_PREVIEW_MAX_BYTES) {
    return { text: await fsp.readFile(filePath, 'utf8'), truncated: false }
  }
  const handle = await fsp.open(filePath, 'r')
  try {
    const buffer = Buffer.alloc(CSV_PREVIEW_MAX_BYTES)
    const { bytesRead } = await handle.read(buffer, 0, CSV_PREVIEW_MAX_BYTES, 0)
    let slice = buffer.subarray(0, bytesRead)
    // Drop the partial last line so the final visible row is complete.
    const lastNewline = slice.lastIndexOf(0x0a)
    if (lastNewline >= 0) slice = slice.subarray(0, lastNewline)
    return { text: slice.toString('utf8'), truncated: true }
  } finally {
    await handle.close()
  }
}

async function loadCsvTable(filePath: string): Promise<CachedCsvTable> {
  const stat = await fsp.stat(filePath)
  const cached = csvTableCache.get(filePath)
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached
  const { text, truncated } = await readCsvSource(filePath, stat)
  const parsed = parseDelimited(text)
  const rawRows = parsed.rows
  const header = rawRows[0] ?? []
  const columns = header.map((cell, index) => cell.trim() || `Column ${index + 1}`)
  let dataRows = rawRows.slice(1)
  const width = dataRows.reduce((max, row) => Math.max(max, row.length), columns.length)
  for (let index = columns.length; index < width; index += 1) columns.push(`Column ${index + 1}`)
  dataRows = dataRows.map((row) => {
    if (row.length === columns.length) return row
    const next = row.slice(0, columns.length)
    while (next.length < columns.length) next.push('')
    return next
  })
  const table: CachedCsvTable = {
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    columns,
    rows: dataRows,
    delimiter: parsed.delimiter,
    truncated,
  }
  csvTableCache.set(filePath, table)
  if (csvTableCache.size > CSV_CACHE_LIMIT) {
    const oldest = csvTableCache.keys().next().value
    if (oldest && oldest !== filePath) csvTableCache.delete(oldest)
  }
  return table
}

function numericValue(value: string): number | null {
  const trimmed = value.trim().replace(/,/g, '')
  if (!trimmed) return null
  const parsed = Number(trimmed)
  return Number.isFinite(parsed) ? parsed : null
}

export interface CsvTableQuery {
  offset?: number
  limit?: number
  search?: string
  sortColumn?: number | null
  sortDir?: 'asc' | 'desc'
}

/** Read one filtered, sorted and paginated slice of a CSV/TSV file. */
export async function readCsvTablePage(
  filePath: string,
  options: CsvTableQuery = {},
): Promise<CsvTablePage> {
  const table = await loadCsvTable(filePath)
  const search = (options.search ?? '').trim().toLowerCase()
  let indices = table.rows.map((_, index) => index)
  if (search) {
    indices = indices.filter((index) =>
      table.rows[index].some((cell) => cell.toLowerCase().includes(search)),
    )
  }
  if (
    typeof options.sortColumn === 'number' &&
    Number.isInteger(options.sortColumn) &&
    options.sortColumn >= 0 &&
    options.sortColumn < table.columns.length
  ) {
    const column = options.sortColumn
    const direction = options.sortDir === 'desc' ? -1 : 1
    const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
    indices = [...indices].sort((left, right) => {
      const a = table.rows[left][column] ?? ''
      const b = table.rows[right][column] ?? ''
      const na = numericValue(a)
      const nb = numericValue(b)
      let compared: number
      if (na !== null && nb !== null) compared = na - nb
      else if (na !== null) compared = -1
      else if (nb !== null) compared = 1
      else compared = collator.compare(a, b)
      return compared * direction || left - right
    })
  }
  const limit = Math.min(
    CSV_MAX_LIMIT,
    Math.max(1, Math.trunc(options.limit ?? CSV_DEFAULT_LIMIT) || CSV_DEFAULT_LIMIT),
  )
  const total = indices.length
  let offset = Math.max(0, Math.trunc(options.offset ?? 0) || 0)
  if (total === 0) offset = 0
  else if (offset >= total) offset = Math.floor((total - 1) / limit) * limit
  const rows = indices.slice(offset, offset + limit).map((index) => table.rows[index])
  return {
    columns: table.columns,
    rowCount: table.rows.length,
    delimiter: table.delimiter,
    truncated: table.truncated,
    total,
    offset,
    limit,
    rows,
  }
}

export async function readFilePreview(filePath: string): Promise<FilePreview> {
  const stat = await fsp.stat(filePath)
  const base = {
    path: filePath,
    name: path.basename(filePath) || filePath,
    size: stat.size,
    modifiedAt: stat.mtime.toISOString(),
    rawUrl: rawUrlFor(filePath),
    downloadUrl: rawUrlFor(filePath, true),
  }
  if (stat.isDirectory()) {
    const entries = await fsp.readdir(filePath, { withFileTypes: true })
    const previewEntries: FilePreviewEntry[] = []
    for (const entry of entries) {
      if (previewEntries.length >= MAX_DIRECTORY_ENTRIES) break
      const entryPath = path.join(filePath, entry.name)
      let entryStat: fs.Stats
      try {
        entryStat = await fsp.stat(entryPath)
      } catch {
        continue
      }
      previewEntries.push({
        name: entry.name,
        path: entryPath,
        kind: entryStat.isDirectory() ? 'directory' : 'file',
        size: entryStat.size,
        modifiedAt: entryStat.mtime.toISOString(),
      })
    }
    previewEntries.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1
      return a.name.localeCompare(b.name)
    })
    return { ...base, kind: 'directory', size: 0, entries: previewEntries }
  }

  let kind = fileKindFor(filePath)
  if (kind === 'binary' && !(await looksBinary(filePath))) kind = 'text'
  if (kind === 'csv') {
    const table = await loadCsvTable(filePath)
    return {
      ...base,
      kind,
      table: {
        columns: table.columns,
        rowCount: table.rows.length,
        delimiter: table.delimiter,
        ...(table.truncated ? { truncated: true } : {}),
      },
    }
  }
  if (kind === 'markdown' || kind === 'text') {
    const handle = await fsp.open(filePath, 'r')
    let content: string
    try {
      const length = Math.min(stat.size, FILE_PREVIEW_LIMIT)
      const buffer = Buffer.alloc(length)
      const { bytesRead } = await handle.read(buffer, 0, length, 0)
      content = buffer.subarray(0, bytesRead).toString('utf8')
      if (bytesRead > 0 && buffer[bytesRead - 1] === 0x0a) content = content.slice(0, -1)
    } finally {
      await handle.close()
    }
    const truncated = stat.size > FILE_PREVIEW_LIMIT
    return { ...base, kind, content, ...(truncated ? { truncated: true } : {}) }
  }
  return { ...base, kind }
}

export function rawContentType(filePath: string, kind: FilePreviewKind): string {
  const extension = path.extname(filePath).toLowerCase()
  if (kind === 'csv') {
    return extension === '.tsv' || extension === '.tab'
      ? 'text/tab-separated-values; charset=utf-8'
      : 'text/csv; charset=utf-8'
  }
  if (kind === 'markdown' || kind === 'text') {
    if (extension === '.html' || extension === '.htm') return 'text/plain; charset=utf-8'
    if (extension === '.svg') return 'text/plain; charset=utf-8'
    if (extension === '.json' || extension === '.jsonl' || extension === '.ndjson') {
      return 'text/plain; charset=utf-8'
    }
    return 'text/plain; charset=utf-8'
  }
  if (kind === 'image') {
    const imageTypes: Record<string, string> = {
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.gif': 'image/gif',
      '.webp': 'image/webp',
      '.bmp': 'image/bmp',
      '.avif': 'image/avif',
    }
    return imageTypes[extension] ?? 'application/octet-stream'
  }
  if (kind === 'pdf') return 'application/pdf'
  return 'application/octet-stream'
}
