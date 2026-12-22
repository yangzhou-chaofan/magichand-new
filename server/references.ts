import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { ReferenceFile } from '../shared/types'

/** Keep a small, predictable reference library per task. */
export const MAX_REFERENCE_FILES = 10
export const MAX_REFERENCE_BYTES = 25 * 1024 * 1024

const MIME_BY_EXTENSION: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.md': 'text/markdown',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.json': 'application/json',
  '.zip': 'application/zip',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
}

export function referencesDir(storeDir: string): string {
  return path.join(storeDir, 'references')
}

function safeFileName(name: string): string {
  const base = path.basename(name.trim()).replace(/\0/g, '')
  const cleaned = base
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
    .replace(/^\.+/, '_')
    .trim()
  return (cleaned || 'reference').slice(0, 120)
}

function mimeForName(name: string): string {
  return MIME_BY_EXTENSION[path.extname(name).toLowerCase()] ?? 'application/octet-stream'
}

/** Store an uploaded reference file in `<storeDir>/references/` and describe it. */
export async function saveReference(
  storeDir: string,
  input: { name: string; mime?: string; data: Buffer },
): Promise<ReferenceFile> {
  const name = path.basename(input.name.trim()).replace(/\0/g, '').slice(0, 200) || 'reference'
  const id = `ref_${randomUUID().slice(0, 12)}`
  const dir = referencesDir(storeDir)
  const folder = path.join(dir, id)
  await fsp.mkdir(folder, { recursive: true })
  const filePath = path.resolve(folder, safeFileName(name))
  await fsp.writeFile(filePath, input.data)
  const mime = (input.mime ?? '').trim().slice(0, 120) || mimeForName(name)
  return {
    id,
    name,
    path: filePath,
    size: input.data.length,
    mime,
    uploadedAt: new Date().toISOString(),
  }
}

/**
 * Accept only references that actually live in this store's reference folder.
 * A client cannot point a task at arbitrary local files through this field.
 */
export function sanitizeReferences(
  raw: unknown,
  storeDir: string,
  limit = MAX_REFERENCE_FILES,
): ReferenceFile[] {
  if (!Array.isArray(raw)) return []
  const dir = path.resolve(referencesDir(storeDir))
  const seen = new Set<string>()
  const out: ReferenceFile[] = []
  for (const item of raw) {
    if (out.length >= limit) break
    if (!item || typeof item !== 'object') continue
    const entry = item as Record<string, unknown>
    if (typeof entry.id !== 'string' || !entry.id.trim()) continue
    if (typeof entry.name !== 'string' || !entry.name.trim()) continue
    if (typeof entry.path !== 'string' || !entry.path.trim()) continue
    const resolved = path.resolve(entry.path)
    if (resolved !== dir && !resolved.startsWith(dir + path.sep)) continue
    if (seen.has(resolved) || !fs.existsSync(resolved)) continue
    const stat = fs.statSync(resolved)
    if (!stat.isFile()) continue
    seen.add(resolved)
    out.push({
      id: entry.id.trim().slice(0, 80),
      name: entry.name.trim().slice(0, 200),
      path: resolved,
      size: typeof entry.size === 'number' && Number.isFinite(entry.size) ? entry.size : stat.size,
      mime:
        typeof entry.mime === 'string' && entry.mime.trim()
          ? entry.mime.trim().slice(0, 120)
          : mimeForName(entry.name),
      uploadedAt:
        typeof entry.uploadedAt === 'string' && entry.uploadedAt.trim()
          ? entry.uploadedAt.trim()
          : stat.mtime.toISOString(),
    })
  }
  return out
}
