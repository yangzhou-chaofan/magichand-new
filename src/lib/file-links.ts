/**
 * Turn a Markdown link target into the path of a workspace file to preview.
 * Returns null for external URLs, in-page anchors and the app's own API/asset
 * routes so those links keep their normal browser behavior.
 */
export function fileLinkPath(href: string | undefined): string | null {
  if (!href) return null
  const value = href.trim()
  if (!value || value.startsWith('#') || value.startsWith('//')) return null
  if (/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(value)) return null
  if (value === '/api' || value.startsWith('/api/')) return null
  if (value.startsWith('/__') || value.startsWith('/favicon')) return null
  const withoutFragment = value.split('#')[0] ?? ''
  const withoutQuery = withoutFragment.split('?')[0] ?? ''
  if (!withoutQuery) return null
  try {
    return decodeURIComponent(withoutQuery)
  } catch {
    return withoutQuery
  }
}

/** Raw-file URL for a workspace path, used when a link opens in a new tab. */
export function fileRawUrl(path: string): string {
  return `/api/files/raw?path=${encodeURIComponent(path)}`
}

/** Resolve a relative link inside a previewed file against that file's folder. */
export function resolveFileLink(baseFile: string, target: string): string {
  if (target.startsWith('/')) return target
  const base = baseFile.split('/')
  base.pop()
  for (const part of target.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') base.pop()
    else base.push(part)
  }
  return base.join('/') || '/'
}
