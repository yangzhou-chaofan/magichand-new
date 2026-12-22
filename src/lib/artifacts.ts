import type { LinkArtifact, NodeArtifact, TableArtifact, TaskNode } from '../../shared/types'

export function isTableArtifact(
  artifact: NodeArtifact | null | undefined,
): artifact is TableArtifact {
  return artifact?.kind === 'table'
}

export function isLinkArtifact(
  artifact: NodeArtifact | null | undefined,
): artifact is LinkArtifact {
  return artifact?.kind === 'link'
}

/** Return the link artifact carried by a link result node, if any. */
export function linkArtifactOf(node: TaskNode): LinkArtifact | undefined {
  if (node.kind !== 'artifact') return undefined
  return isLinkArtifact(node.artifact) ? node.artifact : undefined
}

export function isExternalLink(url: string): boolean {
  return /^(?:https?:)?\/\//i.test(url.trim())
}

/** Short label for a link target, keeping the host + path or workspace path. */
export function linkTargetLabel(url: string): string {
  const raw = url.trim()
  if (!raw) return ''
  if (/^https?:\/\//i.test(raw)) {
    try {
      const parsed = new URL(raw)
      const path = parsed.pathname === '/' ? '' : parsed.pathname
      return `${parsed.hostname}${path}${parsed.search}`
    } catch {
      return raw
    }
  }
  return raw
}
