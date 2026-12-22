import type { LinkArtifact, NodeArtifact, TableArtifact } from '../shared/types'
import { clip } from '../shared/title'

export const MAX_PRINTED_NOTES = 2

export interface ExpandedNodeSpec {
  title: string
  children: ExpandedNodeSpec[]
  /** Markdown body for an aggregate card that collapsed overflow items. */
  body?: string
  /** Number of original items represented by this aggregate card. */
  groupedCount?: number
}

/** Maximum new cards a single agent result may add for each node kind. */
export const MAX_PRINTED_NOTES_PER_RESULT = 8
export const MAX_EXPANSION_NODES_PER_RESULT = 8

export interface TreeExpansionSpec {
  /** Target tree title or session id. */
  tree: string
  /** Existing node path from the tree root, e.g. ['角色CTR优化', '百科UI']. */
  parentPath: string[]
  nodes: ExpandedNodeSpec[]
}

export interface ParsedMapResult {
  /** Assistant text with the Magic Hand metadata and lifted artifact blocks removed. */
  text: string
  intent?: string
  outcome?: string
  artifacts: NodeArtifact[]
  expansions?: TreeExpansionSpec[]
  notes?: ExpandedNodeSpec[]
}

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/
const HOUSEKEEPING = /^(?:[-*]\s*)?(intent|outcome)\s*[:：]\s*(.+)$/i

function cleanInline(value: string): string {
  return value
    .replace(/\\\|/g, '|')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(?<!\w)[*_]([^*_]+)[*_](?!\w)/g, '$1')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function tableCells(line: string): string[] {
  let body = line.trim()
  if (body.startsWith('|')) body = body.slice(1)
  if (body.endsWith('|') && !body.endsWith('\\|')) body = body.slice(0, -1)
  return body.split(/(?<!\\)\|/).map(cleanInline)
}

function isSeparator(line: string): boolean {
  if (!line.includes('|')) return false
  const cells = tableCells(line)
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell.replace(/\s/g, '')))
}

function extractTables(source: string): { title: string | null; artifact: TableArtifact }[] {
  const lines = source.split(/\r?\n/)
  const tables: { title: string | null; artifact: TableArtifact }[] = []
  let title: string | null = null

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (!line?.trim()) continue
    const titleMatch = /^(?:title|heading)\s*[:：]\s*(.+)$/i.exec(line.trim())
    if (titleMatch) {
      title = title || clip(titleMatch[1].trim(), 120)
      continue
    }
    const headingMatch = /^#{1,6}\s+(.+)$/.exec(line.trim())
    if (headingMatch) {
      title = title || clip(headingMatch[1].trim(), 120)
      continue
    }
    if (!line.includes('|') || index + 1 >= lines.length || !isSeparator(lines[index + 1] ?? '')) {
      continue
    }

    const columns = tableCells(line)
    if (columns.length === 0) continue
    const rows: string[][] = []
    let cursor = index + 2
    while (cursor < lines.length && lines[cursor]?.includes('|')) {
      const cells = tableCells(lines[cursor])
      if (cells.length > 0) {
        rows.push(Array.from({ length: columns.length }, (_, cellIndex) => cells[cellIndex] ?? ''))
      }
      cursor += 1
    }
    if (rows.length > 0) {
      tables.push({
        title,
        artifact: {
          kind: 'table',
          title: title || 'Table',
          columns,
          rows,
        },
      })
    }
    title = null
    index = cursor - 1
  }

  return tables
}

function looksLikeLinkTarget(value: string): boolean {
  const target = value.trim()
  if (!target) return false
  if (/^https?:\/\//i.test(target)) return true
  if (/^file:\/\//i.test(target)) return true
  if (/^[a-z][a-z0-9+.-]*:/i.test(target)) return false
  if (/^(?:\/|\.\.?\/)/.test(target)) return true
  if (/[/\\]/.test(target)) return true
  return /\.[a-zA-Z0-9]{1,8}(?:[?#].*)?$/.test(target)
}

/** Normalize a link target to a browser-openable http(s) URL or local file path. */
function normalizeLinkTarget(raw: string): string | null {
  let value = raw.trim()
  if (!value) return null
  if (value.startsWith('<') && value.endsWith('>')) value = value.slice(1, -1).trim()
  if (!looksLikeLinkTarget(value)) return null
  if (/^file:\/\//i.test(value)) {
    try {
      const pathname = decodeURIComponent(new URL(value).pathname)
      return pathname || null
    } catch {
      return null
    }
  }
  return value
}

function linkTitleFromTarget(url: string): string {
  if (/^https?:\/\//i.test(url)) {
    try {
      const parsed = new URL(url)
      const segment = parsed.pathname.split('/').filter(Boolean).pop()
      return segment || parsed.hostname
    } catch {
      return url
    }
  }
  const clean = url.split(/[?#]/)[0] ?? url
  return clean.split('/').filter(Boolean).pop() || 'Link'
}

interface ParsedLinkLine {
  label?: string
  url: string
  description?: string
}

function extractLinks(source: string): ParsedLinkLine[] {
  const links: ParsedLinkLine[] = []
  let pendingTitle: string | undefined
  let pendingDescription: string | undefined
  const push = (label: string | undefined, rawTarget: string) => {
    const url = normalizeLinkTarget(rawTarget)
    if (!url) return
    const cleanLabel = label ? cleanInline(label) : undefined
    links.push({
      ...(cleanLabel ? { label: cleanLabel } : pendingTitle ? { label: pendingTitle } : {}),
      url,
      ...(pendingDescription ? { description: pendingDescription } : {}),
    })
    pendingTitle = undefined
    pendingDescription = undefined
  }

  for (const rawLine of source.split(/\r?\n/)) {
    let line = rawLine.trim()
    if (!line) continue
    line = line.replace(/^(?:[-*+]\s+|\d+[.)]\s+)/, '').trim()
    if (!line) continue

    const titleMeta = /^(?:title|heading)\s*[:：]\s*(.+)$/i.exec(line)
    if (titleMeta) {
      pendingTitle = cleanInline(titleMeta[1].replace(/^["'“”]+|["'“”]+$/g, '')) || pendingTitle
      continue
    }
    const descriptionMeta = /^(?:description|desc|note)\s*[:：]\s*(.+)$/i.exec(line)
    if (descriptionMeta) {
      pendingDescription = cleanInline(descriptionMeta[1]) || pendingDescription
      continue
    }
    const urlMeta = /^(?:url|link|href)\s*[:：]\s*(.+)$/i.exec(line)
    if (urlMeta) {
      push(undefined, urlMeta[1])
      continue
    }

    // Markdown link: [Label](target) or [Label](<target> "title")
    const markdown = /^\[([^\]]+)\]\(\s*(<[^>]+>|[^\s)]+)(?:\s+["'][^"']*["'])?\s*\)$/.exec(line)
    if (markdown) {
      push(markdown[1], markdown[2])
      continue
    }
    // Label | URL
    const piped = /^(.+?)\s*\|\s*(\S+)$/.exec(line)
    if (piped && looksLikeLinkTarget(piped[2])) {
      push(piped[1], piped[2])
      continue
    }
    if (looksLikeLinkTarget(line)) push(undefined, line)
  }
  return links
}

function findClosingFence(lines: string[], start: number, marker: string): number {
  for (let index = start + 1; index < lines.length; index += 1) {
    const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(lines[index] ?? '')
    if (close && close[1][0] === marker[0] && close[1].length >= marker.length) return index
  }
  return -1
}

function parseMeta(lines: string[]): { intent?: string; outcome?: string } {
  let intent: string | undefined
  let outcome: string | undefined
  for (const raw of lines) {
    const match = HOUSEKEEPING.exec(raw.trim())
    if (!match) continue
    const value = cleanInline(match[2].replace(/^["'“”]+|["'“”]+$/g, ''))
    if (!value) continue
    if (match[1].toLowerCase() === 'intent') intent ??= clip(value, 320)
    else outcome ??= clip(value, 360)
  }
  return { intent, outcome }
}

function titleFromInfo(info: string): string | null {
  const match = /title\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s]+))/i.exec(info)
  return match ? cleanInline(match[1] ?? match[2] ?? match[3] ?? '') || null : null
}

function plainTextValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

interface FallbackLink {
  label?: string
  href?: string
}

function parseFallbackLink(fallback: unknown): FallbackLink {
  if (typeof fallback !== 'string') return {}
  const match = /\[([^\]]+)\]\(\s*(<[^>]+>|[^\s)]+)(?:\s+["'][^"']*["'])?\s*\)/.exec(fallback)
  if (!match) return {}
  return {
    label: cleanInline(match[1]),
    href: match[2].replace(/^<|>$/g, ''),
  }
}

/**
 * Resolve an interaction-json `link` component to a clickable link artifact.
 * External links keep their URL; world files and other targets use their
 * workspace path or their fallback Markdown link when one is provided.
 */
function interactionLinkArtifact(component: Record<string, unknown>, fallback: unknown): LinkArtifact | null {
  const target =
    component.target && typeof component.target === 'object'
      ? (component.target as Record<string, unknown>)
      : null
  if (!target) return null
  const presentation =
    component.presentation && typeof component.presentation === 'object'
      ? (component.presentation as Record<string, unknown>)
      : {}
  const anchor = parseFallbackLink(fallback)
  const targetType = plainTextValue(target.type)
  let rawUrl = ''
  if (targetType === 'external-url') {
    rawUrl = plainTextValue(target.url)
  } else if (targetType === 'world-file') {
    if (anchor.href && !/^(?:https?:)?\/\//i.test(anchor.href)) rawUrl = anchor.href
    else {
      const filePath = plainTextValue(target.path)
      if (filePath) rawUrl = filePath.startsWith('/') ? filePath : `/workspace/${filePath}`
    }
  } else {
    rawUrl = anchor.href ?? ''
  }
  if (!rawUrl && anchor.href) rawUrl = anchor.href
  const url = normalizeLinkTarget(rawUrl)
  if (!url) return null

  const name = cleanInline(
    (plainTextValue(presentation.name) || anchor.label || '').replace(/^["'“”]+|["'“”]+$/g, ''),
  )
  const subtitle = cleanInline(
    plainTextValue(presentation.subtitle).replace(/^["'“”]+|["'“”]+$/g, ''),
  )
  const title = clip(name || linkTitleFromTarget(url) || 'Link', 120)
  return {
    kind: 'link',
    title,
    url,
    ...(subtitle ? { description: clip(subtitle, 240) } : {}),
  }
}

/**
 * Lift Neta Studio `<interaction-json>` link components into link artifacts and
 * remove their raw envelope from the displayed answer. Non-link components and
 * blocks inside fenced code stay untouched. Also used to migrate older results.
 */
export function extractInteractionLinks(raw: string): {
  text: string
  artifacts: LinkArtifact[]
} {
  if (!raw.includes('<interaction-json>')) return { text: raw, artifacts: [] }
  const lines = raw.split(/\r?\n/)
  const out: string[] = []
  const artifacts: LinkArtifact[] = []
  let index = 0
  while (index < lines.length) {
    const line = lines[index] ?? ''
    const fence = FENCE_OPEN.exec(line)
    if (fence) {
      const closeIndex = findClosingFence(lines, index, fence[1])
      if (closeIndex < 0) {
        out.push(...lines.slice(index))
        break
      }
      out.push(...lines.slice(index, closeIndex + 1))
      index = closeIndex + 1
      continue
    }
    if (/^\s*<interaction-json>\s*$/i.test(line)) {
      let end = index + 1
      while (end < lines.length && !/^\s*<\/interaction-json>\s*$/i.test(lines[end] ?? '')) end += 1
      if (end < lines.length) {
        let parsed: unknown = null
        try {
          parsed = JSON.parse(lines.slice(index + 1, end).join('\n'))
        } catch {
          parsed = null
        }
        if (parsed && typeof parsed === 'object') {
          const envelope = parsed as Record<string, unknown>
          const component =
            envelope.component && typeof envelope.component === 'object'
              ? (envelope.component as Record<string, unknown>)
              : null
          if (component && component.kind === 'link') {
            const artifact = interactionLinkArtifact(component, envelope.fallback)
            if (artifact) {
              artifacts.push(artifact)
              index = end + 1
              // Drop adjacent blank lines left where the envelope used to be.
              while (index < lines.length && !(lines[index] ?? '').trim()) index += 1
              continue
            }
          }
        }
        out.push(...lines.slice(index, end + 1))
        index = end + 1
        continue
      }
    }
    out.push(line)
    index += 1
  }
  return { text: out.join('\n'), artifacts }
}

function parseTreeExpansionName(info: string, lines: string[]): string {
  const attr = /(?:tree|target)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s]+))/i.exec(info)
  if (attr) return cleanInline(attr[1] ?? attr[2] ?? attr[3] ?? '')
  for (const raw of lines.slice(0, 4)) {
    const match = /^(?:tree|target)\s*[:：]\s*(.+)$/i.exec(raw.trim())
    if (match) return cleanInline(match[1].replace(/^["'“”]+|["'“”]+$/g, ''))
  }
  return ''
}

function splitParentPath(value: string): string[] {
  return value
    .split(/\s*(?:→|->|\/)\s*/)
    .map((part) => cleanInline(part).trim())
    .filter(Boolean)
}

function parseExpandedNodes(lines: string[], maxNodes = 80): ExpandedNodeSpec[] {
  const stack: { indent: number; spec: ExpandedNodeSpec }[] = []
  const roots: ExpandedNodeSpec[] = []
  let count = 0
  for (const rawLine of lines) {
    const line = rawLine.replace(/\t/g, '  ')
    const bullet = /^(\s*)(?:[-*+]|\d+[.)])\s+(.+)$/.exec(line)
    if (!bullet) continue
    const title = cleanInline(bullet[2]).replace(/^["'“”]+|["'“”]+$/g, '')
    if (!title) continue
    if (count >= maxNodes) break
    const spec: ExpandedNodeSpec = { title: clip(title, 120), children: [] }
    const indent = bullet[1].length
    while (stack.length > 0 && indent <= stack[stack.length - 1].indent) stack.pop()
    if (stack.length > 0) stack[stack.length - 1].spec.children.push(spec)
    else roots.push(spec)
    stack.push({ indent, spec })
    count += 1
  }
  return roots
}

function countExpandedNodes(nodes: ExpandedNodeSpec[]): number {
  return nodes.reduce((total, node) => total + 1 + countExpandedNodes(node.children), 0)
}

function specsToMarkdown(nodes: ExpandedNodeSpec[], depth = 0): string {
  const indent = '  '.repeat(depth)
  const lines: string[] = []
  for (const node of nodes) {
    lines.push(`${indent}- ${node.title}`)
    if (node.children.length > 0) lines.push(specsToMarkdown(node.children, depth + 1))
  }
  return lines.join('\n')
}

function splitExpandedNodes(
  nodes: ExpandedNodeSpec[],
  limit: number,
): { kept: ExpandedNodeSpec[]; overflow: ExpandedNodeSpec[]; keptCount: number; overflowCount: number } {
  let remaining = Math.max(0, limit)
  let keptCount = 0
  let overflowCount = 0
  const walk = (
    list: ExpandedNodeSpec[],
  ): { kept: ExpandedNodeSpec[]; overflow: ExpandedNodeSpec[] } => {
    const kept: ExpandedNodeSpec[] = []
    const overflow: ExpandedNodeSpec[] = []
    for (const node of list) {
      if (remaining <= 0) {
        overflow.push(node)
        overflowCount += countExpandedNodes([node])
        continue
      }
      remaining -= 1
      keptCount += 1
      const children = walk(node.children)
      kept.push({
        title: node.title,
        children: children.kept,
        ...(node.body ? { body: node.body } : {}),
        ...(node.groupedCount !== undefined ? { groupedCount: node.groupedCount } : {}),
      })
      overflow.push(...children.overflow)
    }
    return { kept, overflow }
  }
  const result = walk(nodes)
  return { kept: result.kept, overflow: result.overflow, keptCount, overflowCount }
}

function hasGroupedSpec(nodes: ExpandedNodeSpec[]): boolean {
  return nodes.some(
    (node) => node.groupedCount !== undefined || hasGroupedSpec(node.children),
  )
}

function expansionPathKey(expansion: TreeExpansionSpec): string {
  return `${expansion.tree.trim().toLowerCase()}\u0000${expansion.parentPath.join('/').toLowerCase()}`
}

export interface CollapsedPrintedNotes {
  specs: ExpandedNodeSpec[]
  totalCount: number
  shownCount: number
  groupedCount: number
}

/**
 * Keep the first few printed notes as cards and fold the rest into one
 * "More notes (N)" card whose markdown body lists every grouped item.
 * Already-collapsed input is returned untouched so the parser and store can
 * both call this safely.
 */
export function collapsePrintedNoteSpecs(
  specs: ExpandedNodeSpec[],
  limit = MAX_PRINTED_NOTES_PER_RESULT,
): CollapsedPrintedNotes {
  const totalCount = countExpandedNodes(specs)
  if (hasGroupedSpec(specs) || totalCount <= limit) {
    return { specs, totalCount, shownCount: totalCount, groupedCount: 0 }
  }
  const { kept, overflow, keptCount, overflowCount } = splitExpandedNodes(specs, limit)
  const body = specsToMarkdown(overflow)
  const grouped: ExpandedNodeSpec = {
    title: `More notes (${overflowCount})`,
    children: [],
    body,
    groupedCount: overflowCount,
  }
  return {
    specs: [...kept, grouped],
    totalCount,
    shownCount: keptCount,
    groupedCount: overflowCount,
  }
}

export interface CollapsedTreeExpansions {
  expansions: TreeExpansionSpec[]
  totalCount: number
  keptCount: number
  groupedCount: number
  /** Overflow that already landed in the result text because it spanned paths. */
  omitted: TreeExpansionSpec[]
}

/**
 * Cap the number of thought nodes added by magic-expand. Overflow sharing one
 * target path becomes a single "More thoughts (N)" card; overflow targeting
 * several paths stays as markdown in the result text instead of scattering
 * extra cards across the tree.
 */
export function collapseTreeExpansions(
  expansions: TreeExpansionSpec[],
  limit = MAX_EXPANSION_NODES_PER_RESULT,
): CollapsedTreeExpansions {
  const totalCount = expansions.reduce(
    (total, expansion) => total + countExpandedNodes(expansion.nodes),
    0,
  )
  if (expansions.some((expansion) => hasGroupedSpec(expansion.nodes))) {
    return { expansions, totalCount, keptCount: totalCount, groupedCount: 0, omitted: [] }
  }
  let remaining = limit
  let keptCount = 0
  const kept: TreeExpansionSpec[] = []
  const omitted: TreeExpansionSpec[] = []
  for (const expansion of expansions) {
    if (remaining <= 0) {
      omitted.push(expansion)
      continue
    }
    const split = splitExpandedNodes(expansion.nodes, remaining)
    remaining -= split.keptCount
    keptCount += split.keptCount
    if (split.kept.length > 0) kept.push({ ...expansion, nodes: split.kept })
    if (split.overflow.length > 0) {
      omitted.push({ ...expansion, nodes: split.overflow })
    }
  }
  const overflowCount = omitted.reduce(
    (total, expansion) => total + countExpandedNodes(expansion.nodes),
    0,
  )
  if (omitted.length === 0) {
    return { expansions: kept, totalCount, keptCount, groupedCount: 0, omitted: [] }
  }
  if (new Set(omitted.map(expansionPathKey)).size === 1) {
    const first = omitted[0]
    const aggregate: ExpandedNodeSpec = {
      title: `More thoughts (${overflowCount})`,
      children: [],
      body: omitted.map((expansion) => specsToMarkdown(expansion.nodes)).join('\n'),
      groupedCount: overflowCount,
    }
    const target = kept.findIndex((expansion) => expansionPathKey(expansion) === expansionPathKey(first))
    if (target >= 0) {
      kept[target] = { ...kept[target], nodes: [...kept[target].nodes, aggregate] }
    } else {
      kept.push({ tree: first.tree, parentPath: first.parentPath, nodes: [aggregate] })
    }
    return { expansions: kept, totalCount, keptCount, groupedCount: overflowCount, omitted: [] }
  }
  return { expansions: kept, totalCount, keptCount, groupedCount: 0, omitted }
}

function parseExpandBlock(
  info: string,
  lines: string[],
): { tree: string; expansions: TreeExpansionSpec[]; count: number } | null {
  const tree = parseTreeExpansionName(info, lines)
  if (!tree) return null
  const expansions: TreeExpansionSpec[] = []
  let parentPath: string[] | null = null
  let currentLines: string[] = []
  const flush = () => {
    if (!parentPath || parentPath.length === 0 || currentLines.length === 0) return
    const nodes = parseExpandedNodes(currentLines)
    if (nodes.length > 0) expansions.push({ tree, parentPath, nodes })
    currentLines = []
  }
  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    const heading = /^#{1,6}\s+(.+)$/.exec(trimmed)
    if (heading) {
      flush()
      parentPath = splitParentPath(heading[1])
      continue
    }
    if (!parentPath) continue
    currentLines.push(rawLine)
  }
  flush()
  if (expansions.length === 0) return null
  return {
    tree,
    expansions,
    count: expansions.reduce((total, expansion) => total + countExpandedNodes(expansion.nodes), 0),
  }
}

/**
 * Lift `magic-expand` blocks out of a result. Each block names a target tree
 * and one or more parent paths; indented bullet lists become thought nodes.
 */
export function extractTreeExpansions(raw: string): {
  text: string
  expansions: TreeExpansionSpec[]
} {
  if (!raw.includes('magic-expand')) return { text: raw, expansions: [] }
  const lines = raw.split(/\r?\n/)
  const out: string[] = []
  const rawExpansions: { expansion: TreeExpansionSpec; blockIndex: number }[] = []
  const blocks: { tree: string; token: string }[] = []
  let index = 0
  while (index < lines.length) {
    const line = lines[index] ?? ''
    const open = FENCE_OPEN.exec(line)
    if (open) {
      const closeIndex = findClosingFence(lines, index, open[1])
      if (closeIndex < 0) {
        out.push(...lines.slice(index))
        break
      }
      const info = (open[2] ?? '').trim()
      if (/^magic-expand(?:\s|$)/i.test(info)) {
        const parsed = parseExpandBlock(info, lines.slice(index + 1, closeIndex))
        if (parsed) {
          const blockIndex = blocks.length
          const token = `\u0000MAGIC_EXPAND_BLOCK_${blockIndex}\u0000`
          blocks.push({ tree: parsed.tree, token })
          for (const expansion of parsed.expansions) {
            rawExpansions.push({ expansion, blockIndex })
          }
          out.push(token)
          index = closeIndex + 1
          continue
        }
      }
      out.push(...lines.slice(index, closeIndex + 1))
      index = closeIndex + 1
      continue
    }
    out.push(line)
    index += 1
  }
  if (blocks.length === 0) return { text: raw, expansions: [] }

  let remaining = MAX_EXPANSION_NODES_PER_RESULT
  const kept: TreeExpansionSpec[] = []
  const omitted: { expansion: TreeExpansionSpec; blockIndex: number }[] = []
  const keptByBlock = new Map<number, number>()
  for (const item of rawExpansions) {
    if (remaining <= 0) {
      omitted.push(item)
      continue
    }
    const split = splitExpandedNodes(item.expansion.nodes, remaining)
    remaining -= split.keptCount
    if (split.kept.length > 0) {
      kept.push({ ...item.expansion, nodes: split.kept })
      keptByBlock.set(
        item.blockIndex,
        (keptByBlock.get(item.blockIndex) ?? 0) + split.keptCount,
      )
    }
    if (split.overflow.length > 0) {
      omitted.push({
        expansion: { ...item.expansion, nodes: split.overflow },
        blockIndex: item.blockIndex,
      })
    }
  }

  const omittedCount = omitted.reduce(
    (total, item) => total + countExpandedNodes(item.expansion.nodes),
    0,
  )
  const omittedText: string[] = []
  if (omitted.length > 0) {
    if (new Set(omitted.map((item) => expansionPathKey(item.expansion))).size === 1) {
      const first = omitted[0]
      const aggregate: ExpandedNodeSpec = {
        title: `More thoughts (${omittedCount})`,
        children: [],
        body: omitted.map((item) => specsToMarkdown(item.expansion.nodes)).join('\n'),
        groupedCount: omittedCount,
      }
      const target = kept.findIndex(
        (expansion) => expansionPathKey(expansion) === expansionPathKey(first.expansion),
      )
      if (target >= 0) {
        kept[target] = { ...kept[target], nodes: [...kept[target].nodes, aggregate] }
      } else {
        kept.push({
          tree: first.expansion.tree,
          parentPath: first.expansion.parentPath,
          nodes: [aggregate],
        })
      }
      keptByBlock.set(first.blockIndex, (keptByBlock.get(first.blockIndex) ?? 0) + 1)
    } else {
      omittedText.push('', '[Additional expanded items kept in text]', '')
      for (const item of omitted) {
        omittedText.push(
          `### ${item.expansion.tree} / ${item.expansion.parentPath.join(' / ')}`,
        )
        omittedText.push(specsToMarkdown(item.expansion.nodes).trimEnd())
        omittedText.push('')
      }
    }
  }

  let text = out.join('\n')
  for (const [blockIndex, block] of blocks.entries()) {
    const count = keptByBlock.get(blockIndex) ?? 0
    text = text.replace(block.token, `[Expanded tree: ${block.tree} (+${count} nodes)]`)
  }
  if (omittedText.length > 0) {
    text = `${text.trimEnd()}\n${omittedText.join('\n')}`.trim()
  }
  return { text, expansions: kept }
}

/**
 * Parse the map annotations the assistant can emit. The metadata block is
 * plain Markdown so it survives session logging, but the app removes it before
 * displaying the answer. Explicitly marked magic tables and links become
 * result nodes, and magic-expand blocks add thought nodes to another tree.
 */
export function parseMapResult(raw: string): ParsedMapResult {
  const lines = raw.split(/\r?\n/)
  const output: string[] = []
  let intent: string | undefined
  let outcome: string | undefined
  const artifacts: NodeArtifact[] = []
  const notes: ExpandedNodeSpec[] = []
  let tableCount = 0
  let linkCount = 0
  let index = 0

  while (index < lines.length) {
    const open = FENCE_OPEN.exec(lines[index] ?? '')
    if (!open) {
      output.push(lines[index] ?? '')
      index += 1
      continue
    }
    const marker = open[1]
    const info = (open[2] ?? '').trim()
    const closeIndex = findClosingFence(lines, index, marker)
    if (closeIndex < 0) {
      output.push(...lines.slice(index))
      break
    }
    const body = lines.slice(index + 1, closeIndex)

    if (/^magic-meta(?:\s|$)/i.test(info)) {
      const meta = parseMeta(body)
      intent ??= meta.intent
      outcome ??= meta.outcome
      index = closeIndex + 1
      continue
    }

    if (/^magic-table(?:\s|$)/i.test(info)) {
      const requestedTitle = titleFromInfo(info)
      const tables = extractTables(body.join('\n'))
      if (tables.length === 0) {
        output.push(...lines.slice(index, closeIndex + 1))
        index = closeIndex + 1
        continue
      }
      for (const [tableIndex, table] of tables.entries()) {
        tableCount += 1
        const title =
          requestedTitle || table.artifact.title || `Table ${tableCount}`
        const artifact: TableArtifact = { ...table.artifact, title }
        artifacts.push(artifact)
        output.push(`[Result node: ${title}${tableIndex > 0 ? ` ${tableIndex + 1}` : ''}]`)
      }
      index = closeIndex + 1
      continue
    }

    if (/^magic-notes?(?:\s|$)/i.test(info)) {
      // Keep all bullets readable even when a retry has no remaining quota.
      // One extra item detects oversized lists across fences and nesting.
      const remaining = MAX_PRINTED_NOTES + 1 - countExpandedNodes(notes)
      if (remaining > 0) notes.push(...parseExpandedNodes(body, remaining))
      output.push('', ...body, '')
      index = closeIndex + 1
      continue
    }

    if (/^magic-link(?:\s|$)/i.test(info)) {
      const requestedTitle = titleFromInfo(info)
      const links = extractLinks(body.join('\n'))
      if (links.length === 0) {
        output.push(...lines.slice(index, closeIndex + 1))
        index = closeIndex + 1
        continue
      }
      for (const [linkIndex, link] of links.entries()) {
        linkCount += 1
        const fallback = links.length === 1 && requestedTitle ? requestedTitle : ''
        const title =
          fallback ||
          link.label ||
          (links.length > 1 && requestedTitle
            ? `${requestedTitle} ${linkIndex + 1}`
            : '') ||
          linkTitleFromTarget(link.url) ||
          `Link ${linkCount}`
        const artifact: LinkArtifact = {
          kind: 'link',
          title: clip(title, 120),
          url: link.url,
          ...(link.description ? { description: clip(link.description, 240) } : {}),
        }
        artifacts.push(artifact)
        output.push(`[Result node: ${artifact.title}${links.length > 1 ? ` ${linkIndex + 1}` : ''}]`)
      }
      index = closeIndex + 1
      continue
    }

    // Ordinary code fences stay byte-for-byte intact, including tables shown
    // as syntax examples inside them.
    output.push(...lines.slice(index, closeIndex + 1))
    index = closeIndex + 1
  }

  const expanded = extractTreeExpansions(output.join('\n'))
  const interaction = extractInteractionLinks(expanded.text)
  const seenLinkUrls = new Set(
    artifacts.filter((artifact): artifact is LinkArtifact => artifact.kind === 'link').map((artifact) => artifact.url),
  )
  for (const artifact of interaction.artifacts) {
    if (seenLinkUrls.has(artifact.url)) continue
    seenLinkUrls.add(artifact.url)
    artifacts.push(artifact)
  }
  const normalized = interaction.text
    .replace(/\n[ \t]*\n(?:[ \t]*\n)+/g, '\n\n')
    .trim()
  return {
    text: normalized,
    ...(intent ? { intent } : {}),
    ...(outcome ? { outcome } : {}),
    artifacts,
    ...(notes.length && countExpandedNodes(notes) <= MAX_PRINTED_NOTES ? { notes } : {}),
    ...(expanded.expansions.length > 0 ? { expansions: expanded.expansions } : {}),
  }
}

/**
 * Table rows can arrive as a plain Markdown table when the model ignores the
 * magic-table marker. This fallback is opt-in from callers so a protocol-aware
 * answer is never split twice.
 */
export function parseLooseTables(raw: string): TableArtifact[] {
  const lines = raw.split(/\r?\n/)
  const plain: string[] = []
  let index = 0
  while (index < lines.length) {
    const open = FENCE_OPEN.exec(lines[index] ?? '')
    if (!open) {
      plain.push(lines[index] ?? '')
      index += 1
      continue
    }
    const closeIndex = findClosingFence(lines, index, open[1])
    index = closeIndex < 0 ? lines.length : closeIndex + 1
  }
  return extractTables(plain.join('\n')).map((table, tableIndex) => ({
    ...table.artifact,
    title: table.artifact.title === 'Table' ? `Table ${tableIndex + 1}` : table.artifact.title,
  }))
}
