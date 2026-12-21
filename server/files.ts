import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'

/** Text files larger than this are returned truncated in the preview panel. */
export const FILE_PREVIEW_LIMIT = 256 * 1024
const MAX_DIRECTORY_ENTRIES = 500
const BINARY_SNIFF_BYTES = 8192

const MARKDOWN_EXTENSIONS = new Set(['.md', '.markdown'])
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

export type FilePreviewKind = 'directory' | 'markdown' | 'text' | 'image' | 'pdf' | 'binary'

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
  rawUrl: string
  downloadUrl: string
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
