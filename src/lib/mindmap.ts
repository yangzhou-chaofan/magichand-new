import type { TaskNode, TaskNodeKind } from '../../shared/types'
import { stripMarkdown } from '../../shared/title'
import { cardTitle } from './format'
import { descendantsOf } from './layout'

export interface MindmapTreeNode {
  node: TaskNode
  children: MindmapTreeNode[]
}

export interface ThinkingPrompt {
  id: string
  label: string
  text: string
}

/**
 * Four lightweight prompts that turn a blank "add thought" box into a thinking
 * move. They only seed text — nothing is sent until the person submits it.
 */
export const THINKING_PROMPTS: ThinkingPrompt[] = [
  { id: 'why', label: 'Why it matters', text: 'Why does this matter? ' },
  { id: 'opposite', label: 'Opposite', text: 'What if the opposite were true? ' },
  { id: 'missing', label: 'Blind spot', text: 'What am I not seeing here? ' },
  { id: 'next', label: 'Next step', text: 'What is the smallest next step? ' },
]

/** Append a thinking prompt to the draft without discarding what is already written. */
export function insertThinkingPrompt(current: string, prompt: string): string {
  const trimmed = current.replace(/\s+$/, '')
  if (!trimmed) return prompt
  if (trimmed.includes(prompt.trim())) return current
  return `${trimmed}\n${prompt}`
}

export function nodeKind(node: TaskNode): TaskNodeKind {
  return node.kind ?? 'task'
}

export function isEditableNode(node: TaskNode): boolean {
  const kind = nodeKind(node)
  return kind === 'thought' || (kind === 'note' && node.status === 'queued')
}

export function mindmapKindLabel(node: TaskNode): string {
  const kind = nodeKind(node)
  if (kind === 'thought') return 'Thought'
  if (kind === 'note') return 'Note'
  if (kind === 'artifact') return node.artifact?.kind === 'link' ? 'Link' : 'Result'
  return 'Task'
}

export function mindmapNodeTitle(node: TaskNode): string {
  const kind = nodeKind(node)
  if (kind === 'artifact') {
    return (
      stripMarkdown(node.artifact?.title || node.title) ||
      (node.artifact?.kind === 'link' ? 'Result link' : 'Result table')
    )
  }
  if (kind === 'thought' || kind === 'note') {
    return stripMarkdown(node.prompt || node.title) || 'Untitled'
  }
  return cardTitle(node) || stripMarkdown(node.prompt) || 'Untitled task'
}

/**
 * Build a parent → child forest from flat nodes while preserving insertion
 * order. Missing parents, self-parenting and cycles are promoted to roots so a
 * malformed branch can never disappear from the outline.
 */
export function buildMindmapTree(nodes: TaskNode[]): MindmapTreeNode[] {
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const childrenByParent = new Map<string, TaskNode[]>()
  const roots: TaskNode[] = []

  for (const node of nodes) {
    const parentId = node.parentId
    if (parentId && parentId !== node.id && byId.has(parentId)) {
      const list = childrenByParent.get(parentId) ?? []
      list.push(node)
      childrenByParent.set(parentId, list)
    } else {
      roots.push(node)
    }
  }

  const visited = new Set<string>()
  const build = (node: TaskNode): MindmapTreeNode => {
    visited.add(node.id)
    const children = (childrenByParent.get(node.id) ?? [])
      .filter((child) => !visited.has(child.id))
      .map(build)
    return { node, children }
  }

  const tree = roots.map(build)
  // Defensive fallback for malformed parent cycles that never reached a root.
  for (const node of nodes) {
    if (!visited.has(node.id)) tree.push(build(node))
  }
  return tree
}

/** Nodes hidden because one of their ancestors is folded. */
export function foldedDescendants(
  nodes: TaskNode[],
  foldedIds: Iterable<string>,
): Set<string> {
  const existing = new Set(nodes.map((node) => node.id))
  const hidden = new Set<string>()
  for (const id of foldedIds) {
    if (!existing.has(id)) continue
    for (const descendant of descendantsOf(nodes, id)) {
      if (descendant !== id) hidden.add(descendant)
    }
  }
  return hidden
}

/** Filter flat node lists for a folded canvas while keeping the folded nodes. */
export function visibleNodesWithFolds(
  nodes: TaskNode[],
  foldedIds: Iterable<string>,
): TaskNode[] {
  const hidden = foldedDescendants(nodes, foldedIds)
  if (hidden.size === 0) return nodes
  return nodes.filter((node) => !hidden.has(node.id))
}

export function descendantCount(nodes: TaskNode[], id: string): number {
  return Math.max(0, descendantsOf(nodes, id).size - 1)
}

/**
 * Descendant totals for every node in one linear pass. The canvas asks for the
 * fold badge count while rendering each card, so computing it per card on every
 * hover/filter render became quadratic on deep, many-node trees.
 */
export function descendantCounts(
  nodes: readonly { id: string; parentId: string | null }[],
): Map<string, number> {
  const ids = new Set<string>()
  for (const node of nodes) ids.add(node.id)
  const children = new Map<string, string[]>()
  for (const node of nodes) {
    if (!node.parentId || node.parentId === node.id || !ids.has(node.parentId)) continue
    const list = children.get(node.parentId)
    if (list) list.push(node.id)
    else children.set(node.parentId, [node.id])
  }
  const counts = new Map<string, number>()
  const visiting = new Set<string>()
  const visit = (id: string): number => {
    const cached = counts.get(id)
    if (cached !== undefined) return cached
    if (visiting.has(id)) return 0
    visiting.add(id)
    let total = 0
    for (const child of children.get(id) ?? []) total += 1 + visit(child)
    visiting.delete(id)
    counts.set(id, total)
    return total
  }
  for (const node of nodes) {
    if (!counts.has(node.id)) visit(node.id)
  }
  return counts
}

/** Nodes that own at least one child in this tree. */
export function parentNodeIds(nodes: TaskNode[]): string[] {
  const ids = new Set(nodes.map((node) => node.id))
  const parents: string[] = []
  for (const node of nodes) {
    if (node.parentId && node.parentId !== node.id && ids.has(node.parentId)) {
      parents.push(node.parentId)
    }
  }
  return [...new Set(parents)]
}

function markdownForNode(node: TaskNode): string {
  const kind = nodeKind(node)
  const label = mindmapKindLabel(node)
  if (kind === 'artifact') {
    if (node.artifact?.kind === 'link') {
      return `[${label}] ${mindmapNodeTitle(node)} — ${node.artifact.url}`
    }
    const rows = node.artifact?.kind === 'table' ? node.artifact.rows.length : 0
    const columns = node.artifact?.kind === 'table' ? node.artifact.columns.length : 0
    return `[${label}] ${mindmapNodeTitle(node)} (${rows} × ${columns})`
  }
  if (kind === 'thought' || kind === 'note') {
    return `[${label}] ${stripMarkdown(node.prompt || node.title)}`
  }
  const status = node.status === 'done' ? '' : ` · ${node.status}`
  const outcome = node.outcome ? ` — ${stripMarkdown(node.outcome)}` : ''
  return `[Task${status}] ${mindmapNodeTitle(node)}${outcome}`
}

/** Portable Markdown outline that can be pasted into notes or another tool. */
export function formatMindmapMarkdown(nodes: TaskNode[], title?: string): string {
  const lines: string[] = title ? [`## ${title}`, ''] : []
  const visit = (item: MindmapTreeNode, depth: number) => {
    lines.push(`${'  '.repeat(depth)}- ${markdownForNode(item.node)}`)
    for (const child of item.children) visit(child, depth + 1)
  }
  for (const root of buildMindmapTree(nodes)) visit(root, 0)
  return lines.join('\n').trimEnd()
}
