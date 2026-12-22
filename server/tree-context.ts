import type { SessionRecord, TaskNode } from '../shared/types'
import { isPrintedNote } from '../shared/node-kind'
import { clip, stripMarkdown } from '../shared/title'

const MAX_OUTLINE_NODES = 80

/** Appended to every task prompt so an agent does not block on an unbounded search. */
export const SEARCH_TIMEBOX_NOTE =
  '[Timeboxing: scope searches to the relevant paths and exclude build/cache dirs; wrap long commands, network calls and queries in explicit timeouts. If a search or lookup yields nothing useful after about 60 seconds, stop it, do not repeat the same broad scan; try one narrower alternative (known file/env/config or bounded query), or ask the user instead of waiting. Never recursively grep the workspace for credentials — check explicit env vars or ask which file/variable is missing.]'

function kindOf(node: TaskNode): TaskNode['kind'] {
  return node.kind ?? 'task'
}

function kindLabel(node: TaskNode): string {
  const kind = kindOf(node)
  if (kind === 'thought') return 'thought'
  if (kind === 'note') return isPrintedNote(node) ? 'printed note' : 'human note'
  if (kind === 'artifact') return node.artifact?.kind === 'link' ? 'result link' : 'result table'
  return 'task'
}

function nodeLabel(node: TaskNode): string {
  const kind = kindOf(node)
  if (kind === 'artifact') return clip(stripMarkdown(node.artifact?.title || node.title), 50)
  if (kind === 'thought' || kind === 'note') return clip(stripMarkdown(node.prompt || node.title), 50)
  return clip(stripMarkdown(node.summary || node.title), 50)
}

function describeNode(node: TaskNode): string {
  const kind = kindOf(node)
  if (kind === 'artifact') {
    const artifact = node.artifact
    if (artifact?.kind === 'link') {
      return `[${kindLabel(node)}] ${clip(stripMarkdown(artifact.title || node.title), 80)} — ${clip(stripMarkdown(artifact.url), 140)}`
    }
    const rows = artifact?.rows.length ?? 0
    const columns = artifact?.columns.length ?? 0
    return `[${kindLabel(node)}] ${clip(stripMarkdown(artifact?.title || node.title), 80)} (${rows} × ${columns})`
  }
  const status =
    kind === 'thought' || isPrintedNote(node) ? '' : ` · ${node.status}${node.forked ? ' · fork' : ''}`
  if (kind === 'thought' || kind === 'note') {
    return `[${kindLabel(node)}${status}] ${clip(stripMarkdown(node.prompt || node.title), 140)}`
  }
  const outcome = node.outcome
    ? clip(stripMarkdown(node.outcome), 100)
    : node.result
      ? clip(stripMarkdown(node.result.replace(/\[Result node:[^\]]*\]/g, ' ')), 100)
      : ''
  const title = clip(stripMarkdown(node.summary || node.title), 90)
  return `[${kindLabel(node)}${status}] ${title}${outcome ? ` — ${outcome}` : ''}`
}

function childrenMap(nodes: TaskNode[]): Map<string | null, TaskNode[]> {
  const ids = new Set(nodes.map((node) => node.id))
  const map = new Map<string | null, TaskNode[]>()
  for (const node of nodes) {
    const parent =
      node.parentId && ids.has(node.parentId) && node.parentId !== node.id ? node.parentId : null
    const list = map.get(parent) ?? []
    list.push(node)
    map.set(parent, list)
  }
  return map
}

function pathToNode(nodes: TaskNode[], nodeId: string): TaskNode[] {
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const path: TaskNode[] = []
  const seen = new Set<string>()
  let current = byId.get(nodeId)
  while (current && !seen.has(current.id)) {
    seen.add(current.id)
    path.unshift(current)
    current = current.parentId ? byId.get(current.parentId) : undefined
  }
  return path
}

/**
 * A human-readable outline of one tree with the focus node marked by ◆. The
 * agent receives this alongside a prompt so it can reason about the node's
 * actual position (ancestors, siblings, children, free thoughts) rather than
 * only the flat DSH session history.
 */
export function buildSessionTreeContext(
  nodes: TaskNode[],
  focusNodeId: string,
  sessionTitle?: string,
): string {
  const path = pathToNode(nodes, focusNodeId)
  const pathText =
    path.length > 0
      ? path
          .map((node, index) => {
            const label = nodeLabel(node)
            return index === path.length - 1 ? `◆ ${label}` : label
          })
          .join(' → ')
      : '◆ (new node)'

  const children = childrenMap(nodes)
  const lines: string[] = []
  const visited = new Set<string>()
  let truncated = 0

  const visit = (node: TaskNode, depth: number) => {
    if (visited.has(node.id)) return
    if (lines.length >= MAX_OUTLINE_NODES) {
      truncated += 1
      return
    }
    visited.add(node.id)
    const marker = node.id === focusNodeId ? '◆' : '-'
    lines.push(`${'  '.repeat(depth)}${marker} ${describeNode(node)}`)
    for (const child of children.get(node.id) ?? []) visit(child, depth + 1)
  }

  for (const root of children.get(null) ?? []) visit(root, 0)
  // Defensive fallback for malformed cycles that never reached a root.
  for (const node of nodes) visit(node, 0)
  const remaining = nodes.length - visited.size
  const omitted = remaining + truncated

  return [
    `Tree: "${sessionTitle || 'Untitled session'}"`,
    `Node position: ${pathText}`,
    'Tree outline (indentation = parent → child; ◆ marks this node):',
    ...lines,
    ...(omitted > 0 ? [`… (${omitted} more ${omitted === 1 ? 'node' : 'nodes'} omitted)`] : []),
  ].join('\n')
}

function hasBranching(nodes: TaskNode[]): boolean {
  const ids = new Set(nodes.map((node) => node.id))
  const roots = new Set<string>()
  const childCounts = new Map<string, number>()
  for (const node of nodes) {
    // Artifacts and printed bullet notes are output leaves, not map branches.
    if (kindOf(node) === 'artifact' || isPrintedNote(node)) continue
    const parent = node.parentId && ids.has(node.parentId) ? node.parentId : null
    if (!parent) roots.add(node.id)
    else childCounts.set(parent, (childCounts.get(parent) ?? 0) + 1)
  }
  if (roots.size > 1) return true
  return [...childCounts.values()].some((count) => count > 1)
}

/**
 * Decide whether a prompt needs the map context. Notes always do. Normal
 * tasks also get it once the tree contains free thoughts or real branches, so
 * the agent can see those additions even though DSH only stores a flat session
 * transcript.
 */
export interface NodePromptOptions {
  /** True when this node runs in a newly inherited/forked DSH session. */
  forked?: boolean
  /**
   * True when this fork session already received tree context on an earlier
   * node, so its conversation already holds the same outline and history.
   */
  sessionSeeded?: boolean
  /**
   * True when an idle session from the tree's worker pool is reused outside
   * the preferred ancestor chain. Its conversation may belong to another
   * branch, so the full current tree context must be re-injected.
   */
  poolReused?: boolean
  /** Other nodes queued/running in this project tree at dispatch time. */
  activeNodes?: TaskNode[]
  /** True when the node is continuing after a server restart. */
  resume?: boolean
  /** False when the interrupted run's DSH session could not be reused. */
  reusedSession?: boolean
  /** Absolute path to the live tree board shared through the workspace. */
  boardPath?: string
  /** Command template for reading one node's full context on demand. */
  contextCommand?: string
  /**
   * True when the scheduler rotated away from an over-budget chat and opened
   * a fresh compact session instead of inheriting the old transcript.
   */
  compactReset?: boolean
  /** Cohub executor receiving a bounded initial handoff or incremental updates. */
  syncSessionId?: string
}

export function needsTreeContext(
  node: TaskNode,
  sessionNodes: TaskNode[],
  forked = false,
): boolean {
  if (forked) return true
  if (kindOf(node) === 'note' && !isPrintedNote(node)) return true
  if (sessionNodes.some((item) => kindOf(item) === 'thought')) return true
  if (sessionNodes.some((item) => item.forked)) return true
  return hasBranching(sessionNodes)
}

function buildActiveTasks(activeNodes: TaskNode[]): string {
  if (activeNodes.length === 0) return 'Active tasks in this project right now: none.'
  const lines = activeNodes.map((node) => {
    const last = node.activity.at(-1)
    const progress =
      node.status === 'running' && last
        ? ` (working: ${[last.name, last.detail].filter(Boolean).join(' · ')})`
        : ''
    return `- [${kindLabel(node)} · ${node.status}] ${nodeLabel(node)} — ${clip(
      stripMarkdown(node.prompt || node.title),
      160,
    )}${progress}`
  })
  return [
    'Active tasks in this project right now (other sessions may still be running):',
    ...lines,
  ].join('\n')
}

function buildParallelNotice(activeNodes: TaskNode[]): string {
  const lines = [
    '[Parallel execution — inherited DSH session]',
    'This node was admitted while another turn in the tree was busy or its original session was unavailable. It runs in a separate inherited DSH session with the project tree context below; other tasks may still be running in parallel in the same workspace.',
  ]
  if (activeNodes.length > 0) {
    lines.push(
      buildActiveTasks(activeNodes),
      'Before acting, decide whether this request can safely run in parallel with the active tasks above. If it overlaps with or depends on their work, do not make conflicting changes; briefly explain what should wait instead. Otherwise proceed normally and report the result.',
    )
  } else {
    lines.push('No other tasks are active right now; proceed normally.')
  }
  return lines.join('\n')
}

function buildRecentContext(nodes: TaskNode[], focusId: string): string {
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const ancestorIds = new Set<string>()
  let current = byId.get(focusId)?.parentId ?? null
  while (current && !ancestorIds.has(current)) {
    ancestorIds.add(current)
    current = byId.get(current)?.parentId ?? null
  }
  const completed = nodes.filter(
    (node) =>
      node.id !== focusId &&
      kindOf(node) !== 'thought' &&
      !isPrintedNote(node) &&
      node.status === 'done',
  )
  // Prefer completed ancestors (the branch this task continues), then the
  // most recent completed nodes elsewhere in the tree. Artifacts are included
  // so a fork knows a sibling produced a result table.
  const selected: TaskNode[] = []
  const selectedIds = new Set<string>()
  const add = (node: TaskNode) => {
    if (selected.length >= 8 || selectedIds.has(node.id)) return
    selectedIds.add(node.id)
    selected.push(node)
  }
  for (const node of completed.filter((item) => ancestorIds.has(item.id)).slice(-4)) {
    add(node)
  }
  for (const node of completed
    .filter((item) => !ancestorIds.has(item.id) && kindOf(item) !== 'artifact')
    .slice(-6)) {
    add(node)
  }
  const artifactTitles = new Set<string>()
  for (const node of completed) {
    if (selected.length >= 8 || kindOf(node) !== 'artifact') continue
    const title = stripMarkdown(node.artifact?.title || node.title)
    if (!title || artifactTitles.has(title)) continue
    artifactTitles.add(title)
    add(node)
  }
  const lines: string[] = []
  for (const node of selected) {
    if (kindOf(node) === 'artifact') {
      const artifact = node.artifact
      const title = clip(stripMarkdown(artifact?.title || node.title), 90)
      if (artifact?.kind === 'link') {
        lines.push(`- [result link] ${title} — ${clip(stripMarkdown(artifact.url), 180)}`)
        continue
      }
      const table =
        artifact?.kind === 'table'
          ? ` (${artifact.rows.length} rows × ${artifact.columns.length} columns)`
          : ''
      lines.push(`- [result table] ${title}${table}`)
      continue
    }
    const outcome = clip(stripMarkdown(node.outcome || ''), 160)
    const result = clip(
      stripMarkdown(node.result || '').replace(/\[Result node:[^\]]*\]/g, ' '),
      420,
    )
    const detail = [outcome, result && result !== outcome ? result : ''].filter(Boolean).join(' / ')
    if (!detail) continue
    lines.push(`- [${kindLabel(node)}] ${nodeLabel(node)} — ${detail}`)
  }
  if (lines.length === 0) return ''
  return [
    'Inherited project context (completed ancestors and recent nodes in this tree):',
    ...lines,
  ].join('\n')
}

// Use the last successful turn's START, not completion: sibling results
// produced during that turn were not in the snapshot it received. Nodes
// persist this cursor across restarts without a second synchronization store.
function handoffContext(
  nodes: TaskNode[], focus: TaskNode, title: string, executor: string, fresh: boolean,
): string | undefined {
  let since = 0
  if (!fresh) {
    for (const n of nodes) {
      if (n.id === focus.id || n.execDshSessionId !== executor || n.status !== 'done') continue
      since = Math.max(since, Date.parse(n.startedAt ?? '') || 0)
    }
    if (!since) return undefined
  }
  const path = pathToNode(nodes, focus.id)
  const ancestors = new Set(path.map((n) => n.id))
  const changedAt = (n: TaskNode) => Date.parse(n.completedAt ?? n.updatedAt) || 0
  const changes = nodes.filter((n) =>
    n.id !== focus.id && n.status !== 'running' && n.status !== 'queued' &&
    (!since || (n.execDshSessionId !== executor && changedAt(n) >= since)),
  ).sort((a, b) => changedAt(b) - changedAt(a))
  // Reserve space for the immediate lineage and fresh sibling results, even
  // on deep trees. IDs let the agent retrieve full output on demand.
  const nearest = changes.filter((n) => ancestors.has(n.id)).slice(0, 4)
  const selected = [...new Set([...nearest, ...changes])].slice(0, 8)
  const position = path.slice(-5).map((n) => `${n.id === focus.id ? '◆ ' : ''}${nodeLabel(n)} (${n.id})`)
  return [
    `Tree: "${title}"`,
    `Node position: ${path.length > 5 ? '… → ' : ''}${position.join(' → ')}`,
    since ? 'Changes since your last task (other branches):' : 'Compact handoff (ancestors and recent results):',
    ...selected.map((n) => `- ${n.id}: ${describeNode(n)}`),
    ...(selected.length ? [] : ['- None.']),
    ...(changes.length > selected.length ? [`More nodes on the live tree board: ${changes.length - selected.length}.`] : []),
  ].join('\n')
}

function buildPoolReuseNotice(): string {
  return [
    '[Reused parallel session]',
    'This node is routed to an idle session from the same tree that already handled other work. Do not assume its earlier conversation belongs to the current task. Use the current tree context, active tasks and live tree board below as the source of truth; ignore stale plans from earlier branches and work only on the current node.',
  ].join('\n')
}

function buildResumeBlock(node: TaskNode, reusedSession: boolean): string {
  const stoppedByUser = node.resumeReason === 'stopped'
  const lines = stoppedByUser
    ? [
        reusedSession
          ? 'The user stopped this task and has now resumed it. Its DSH session still holds the earlier conversation. Continue from the preserved progress below and do not redo work that already finished.'
          : 'The user stopped this task and has now resumed it. Continue from the preserved progress below; inspect the workspace to verify what already landed and avoid redoing completed work.',
      ]
    : [
        reusedSession
          ? 'This node was interrupted when the local Magic Hand server restarted. Its DSH session was resumed, so your earlier conversation is still available. Continue from where you stopped and do not redo work that already finished.'
          : 'This node was interrupted when the local Magic Hand server restarted and its earlier DSH session could not be reused. Use the preserved progress and tree context below to continue; inspect the workspace to verify what already landed and avoid redoing completed work.',
      ]
  const partialLabel = stoppedByUser
    ? 'Preserved partial output from before the stop:'
    : 'Preserved partial output from the interrupted run:'
  const activityLabel = stoppedByUser
    ? 'Recent activity before the stop:'
    : 'Recent activity before the interruption:'
  const todoLabel = stoppedByUser
    ? 'Todo state before the stop:'
    : 'Todo state before the interruption:'
  const partial = clip(
    stripMarkdown((node.result || '').replace(/\[Result node:[^\]]*\]/g, ' ')),
    1200,
  )
  if (partial) lines.push(partialLabel, partial)
  const recentActivity = node.activity.slice(-6)
  if (recentActivity.length > 0) {
    lines.push(
      activityLabel,
      ...recentActivity.map((entry) => {
        const detail = entry.detail ? `: ${clip(stripMarkdown(entry.detail), 200)}` : ''
        return `- ${entry.name}${detail}`
      }),
    )
  }
  const todos = node.todos.filter((todo) => todo.content)
  if (todos.length > 0) {
    lines.push(
      todoLabel,
      ...todos.map((todo) => `- [${todo.status}] ${clip(todo.content, 160)}`),
    )
  }
  lines.push('Continue this task now and return the complete final outcome for this node.')
  return lines.join('\n')
}

export function buildReferencesBlock(node: TaskNode): string {
  const references = (node.references ?? []).filter((ref) => ref && ref.name && ref.path)
  if (references.length === 0) return ''
  const lines = references.map((ref) => {
    const size = ref.size < 1024 ? `${ref.size} B` : `${Math.max(1, Math.round(ref.size / 1024))} KB`
    const meta = [size, ref.mime].filter(Boolean).join(', ')
    return `- ${stripMarkdown(ref.name)} (${meta}) — ${ref.path}`
  })
  return [
    'Reference files attached to this node (read them when relevant before acting):',
    ...lines,
  ].join('\n')
}

export function buildNodePrompt(
  node: TaskNode,
  session: SessionRecord,
  sessionNodes: TaskNode[],
  options: NodePromptOptions = {},
): string {
  const forked = Boolean(options.forked)
  const seeded = Boolean(options.sessionSeeded)
  const poolReused = Boolean(options.poolReused)
  const freshFork = forked && (!seeded || poolReused)
  const parallelDispatch = freshFork || poolReused
  const resuming = Boolean(options.resume)
  const reusedSession = options.reusedSession !== false
  const revised = (node.inputRevision ?? 0) > 0
  const referencesBlock = buildReferencesBlock(node)
  const handoff = options.syncSessionId
    ? handoffContext(sessionNodes, node, session.title, options.syncSessionId, Boolean(options.compactReset))
    : undefined
  // A seeded fork session (and the main session) already carries earlier
  // conversation turns. Only inject the full tree context when this session
  // has never seen it, or when the run resumes / the user revised the input /
  // the session is borrowed from the fork pool for another branch.
  if (!handoff && seeded && !poolReused && !resuming && !revised && kindOf(node) !== 'note') {
    const notes: string[] = []
    if (options.boardPath) {
      notes.push(
        `[This session already has the tree context in earlier turns. Live tree board: ${options.boardPath} — refresh it before acting if other tasks may have landed new results.]`,
      )
    }
    if (options.contextCommand) {
      notes.push(
        `[Need another node's full result or context? Read it on demand, only if needed: ${options.contextCommand}]`,
      )
    }
    notes.push(SEARCH_TIMEBOX_NOTE)
    const parts = [node.prompt]
    if (notes.length > 0) parts.push(notes.join('\n'))
    if (referencesBlock) parts.push(referencesBlock)
    return parts.join('\n\n')
  }
  if (!handoff && !resuming && !forked && !poolReused && !revised && !needsTreeContext(node, sessionNodes)) {
    const parts = [node.prompt, SEARCH_TIMEBOX_NOTE]
    if (referencesBlock) parts.push(referencesBlock)
    return parts.join('\n\n')
  }
  const context = handoff ?? buildSessionTreeContext(sessionNodes, node.id, session.title)
  const blocks: string[] = []
  if (resuming) blocks.push(buildResumeBlock(node, reusedSession))
  if (handoff) {
    if (options.activeNodes?.length) {
      blocks.push(buildActiveTasks(options.activeNodes),
        'Check for conflicts before acting. Do not make overlapping changes; explain what should wait.')
    }
    if (poolReused) blocks.push(buildPoolReuseNotice())
  } else if (resuming) {
    if (forked || poolReused) blocks.push(buildActiveTasks(options.activeNodes ?? []))
    if (poolReused) blocks.push(buildPoolReuseNotice())
  } else if (parallelDispatch) {
    blocks.push(buildParallelNotice(options.activeNodes ?? []))
    if (poolReused) blocks.push(buildPoolReuseNotice())
  }
  if (options.compactReset) {
    blocks.push(
      'Fresh compact session: the earlier raw conversation history was intentionally not inherited due to model routing or context limits. Use the handoff and live board below; read full node results on demand when needed.',
    )
  }
  blocks.push(context)
  if (options.boardPath) {
    blocks.push(
      `Live tree board (all nodes, current statuses, partial results; read or refresh it when coordinating with parallel tasks): ${options.boardPath}`,
    )
  }
  if (options.contextCommand) {
    blocks.push(
      `Need another node's full result or context (beyond the summary above)? Read one node on demand, only if needed: ${options.contextCommand}`,
    )
  }
  if (referencesBlock) blocks.push(referencesBlock)
  blocks.push(SEARCH_TIMEBOX_NOTE)
  blocks.push(
    'Runtime note: do not run pm2 restart/reload or stop the Magic Hand server from inside a task — it terminates your own DSH session and any parallel tasks. If backend code needs a restart to take effect, finish the task and report that a restart is pending.',
  )
  if (parallelDispatch && !handoff) {
    const recent = buildRecentContext(sessionNodes, node.id)
    if (recent) blocks.push(recent)
  }
  const revisionNote = revised
    ? "The user revised this node's input after an earlier evaluation. Re-evaluate the situation using the current input below; treat the previous answer as possibly outdated rather than repeating it."
    : ''
  if (kindOf(node) === 'note') {
    const noteHeader = resuming
      ? node.resumeReason === 'stopped'
        ? '[Magic Hand project map — continuation · human node]'
        : '[Magic Hand project map — continuation after restart · human node]'
      : parallelDispatch
        ? '[Magic Hand project map — parallel human node]'
        : '[Magic Hand project map — human node]'
    return [
      noteHeader,
      ...blocks,
      ...(revisionNote ? [revisionNote] : []),
      '--- HUMAN NODE (at the marked position) ---',
      node.prompt,
      '--- END HUMAN NODE ---',
      'Read this node together with its position in the tree and the session context. Decide whether it changes the plan, answers a question, reveals work, or is just a free-map thought. Act or respond concisely when needed. If no response or action is needed, reply exactly "No action needed."',
    ].join('\n')
  }
  const taskHeader = resuming
    ? forked
      ? '[Magic Hand project map — continuation after restart · parallel session]'
      : '[Magic Hand project map — continuation after restart]'
    : parallelDispatch
      ? '[Magic Hand project map — parallel task]'
      : '[Magic Hand project map — tree context]'
  return [
    taskHeader,
    ...blocks,
    ...(revisionNote ? [revisionNote] : []),
    '--- USER TASK ---',
    node.prompt,
  ].join('\n')
}
