import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type {
  ApprovalRequest,
  ForestState,
  RuntimeInfo,
  NodeArtifact,
  ReferenceFile,
  SessionRecord,
  TaskNode,
  TurnCost,
} from '../shared/types'
import type { HistoricalTurnCost } from './dsh-bridge'
import { deriveSessionTitle, deriveTaskTitle, stripMarkdown } from '../shared/title'
import { isPrintedNote } from '../shared/node-kind'
import { approvalRuleKey } from './approvals'
import {
  MAX_EXPANSION_NODES_PER_RESULT,
  MAX_PRINTED_NOTES,
  collapseTreeExpansions,
  extractInteractionLinks,
  extractTreeExpansions,
  type ExpandedNodeSpec,
  type TreeExpansionSpec,
} from './map-protocol'

const TERMINAL: TaskNode['status'][] = ['done', 'error', 'cancelled']

export const INTERRUPTED_ERROR =
  'Interrupted when the local server stopped before this task finished.'

/** Default title for an empty tree before its first task names it. */
export const NEW_TREE_TITLE = 'New tree'

/** True when a node was cut off by a local server restart rather than failing on its own. */
export function isInterruptedNode(node: TaskNode): boolean {
  if (node.finishReason === 'interrupted') return true
  return (node.error ?? '').startsWith('Interrupted when the local server stopped')
}

/**
 * State for a node that is queued to continue after a restart. Partial output,
 * activity, todos, and the execution session stay intact; only run-level
 * markers are reset so the queued continuation becomes the active run.
 */
function continuationPatch(reason: 'restart' | 'stopped' = 'restart'): Partial<TaskNode> {
  return {
    status: 'queued',
    resumeRequested: true,
    execModel: undefined,
    resumeReason: reason,
    error: null,
    finishReason: null,
    completedAt: null,
    startedAt: null,
    durationMs: null,
    dshMessageId: null,
    needsReevaluation: false,
  }
}

export class ForestStore {
  data: ForestState
  private readonly file: string
  private readonly listeners = new Set<() => void>()
  private saveTimer: NodeJS.Timeout | null = null

  constructor(file: string, runtime: RuntimeInfo, seed?: () => Pick<ForestState, 'sessions' | 'nodes'>) {
    this.file = file
    fs.mkdirSync(path.dirname(file), { recursive: true })
    let loaded: Pick<ForestState, 'sessions' | 'nodes'> | null = null
    let loadedRevision: number | null = null
    try {
      if (fs.existsSync(file)) {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Pick<
          ForestState,
          'sessions' | 'nodes'
        > & { revision?: unknown }
        if (Array.isArray(parsed.sessions) && Array.isArray(parsed.nodes)) {
          loaded = parsed
          if (
            typeof parsed.revision === 'number' &&
            Number.isFinite(parsed.revision) &&
            parsed.revision > 0
          ) {
            loadedRevision = parsed.revision
          }
        }
      }
    } catch (error) {
      console.error('[magichand] could not read state; starting clean:', error)
    }
    const base = loaded ?? seed?.() ?? { sessions: [], nodes: [] }
    // Snapshots from a new server process must still sort after the ones the
    // browser saw before a restart. Persist the counter and fall back to the
    // wall clock for legacy state files that predate `revision`.
    const revision =
      loadedRevision === null ? Date.now() : Math.max(Date.now(), loadedRevision + 1)
    this.data = {
      sessions: base.sessions,
      nodes: base.nodes,
      runtime,
      revision,
    }
    this.normalizeInterrupted()
    this.applyRecoveries()
    this.migrateInteractionLinks()
    this.migrateTreeExpansions()
    this.normalizeSessionTitles()
    this.normalizeNodeTitles()
    this.persist()
  }

  get state(): ForestState {
    return this.data
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private notify(): void {
    this.data.revision += 1
    this.persistSoon()
    for (const listener of this.listeners) {
      try {
        listener()
      } catch (error) {
        console.error('[magichand] state listener failed:', error)
      }
    }
  }

  /**
   * One-off data repairs written after a manual audit (for example, nodes that
   * were marked interrupted even though their work had already landed). The
   * sidecar file is applied once on the next boot, then renamed so it never
   * overwrites later edits to the same node.
   */
  private applyRecoveries(): void {
    const recoveryFile = `${this.file}.recoveries.json`
    if (!fs.existsSync(recoveryFile)) return
    try {
      const parsed = JSON.parse(fs.readFileSync(recoveryFile, 'utf8')) as Array<{
        id?: unknown
        patch?: Partial<TaskNode>
      }>
      if (!Array.isArray(parsed)) throw new Error('recoveries must be an array')
      for (const entry of parsed) {
        if (!entry || typeof entry.id !== 'string' || !entry.patch) continue
        if (!this.nodeById(entry.id)) continue
        this.updateNode(entry.id, entry.patch, false)
      }
      fs.renameSync(recoveryFile, `${recoveryFile}.applied`)
    } catch (error) {
      console.error('[magichand] could not apply node recoveries:', error)
    }
  }

  /**
   * Results saved before interaction-json parsing existed may still contain
   * link components in their text. Lift those into link result nodes once on
   * boot and strip the raw envelope so the link lives on the map instead of
   * hiding in the result detail.
   */
  private migrateInteractionLinks(): void {
    let changed = false
    const added: TaskNode[] = []
    for (const node of [...this.data.nodes]) {
      if (typeof node.result !== 'string' || !node.result.includes('<interaction-json>')) continue
      const extracted = extractInteractionLinks(node.result)
      if (extracted.artifacts.length === 0) continue
      const seen = new Set<string>()
      for (const child of this.data.nodes) {
        if (child.parentId !== node.id) continue
        if (child.artifact?.kind === 'link') seen.add(child.artifact.url)
      }
      for (const child of added) {
        if (child.parentId === node.id && child.artifact?.kind === 'link') seen.add(child.artifact.url)
      }
      node.result = extracted.text.trim()
      changed = true
      const now = new Date().toISOString()
      for (const artifact of extracted.artifacts) {
        if (seen.has(artifact.url)) continue
        seen.add(artifact.url)
        added.push({
          id: `result_${randomUUID().slice(0, 12)}`,
          sessionId: node.sessionId,
          parentId: node.id,
          title: artifact.title,
          prompt: '',
          kind: 'artifact',
          author: 'agent',
          status: 'done',
          result: '',
          error: null,
          createdAt: node.completedAt ?? node.updatedAt ?? now,
          updatedAt: now,
          startedAt: null,
          completedAt: node.completedAt ?? node.updatedAt ?? now,
          dshMessageId: null,
          finishReason: 'artifact',
          durationMs: null,
          todos: [],
          activity: [],
          artifact,
          summary: artifact.title,
          outcome: artifact.url,
          resultReadAt: now,
        })
      }
    }
    if (changed) this.data.nodes = [...this.data.nodes, ...added]
  }

  private normalizeSessionTitles(): void {
    let changed = false
    for (const session of this.data.sessions) {
      const cleanTitle = stripMarkdown(session.title)
      if (cleanTitle && cleanTitle !== session.title) {
        session.title = cleanTitle
        changed = true
      }
    }
    if (changed) this.data.sessions = [...this.data.sessions]
  }

  /** Refresh prompt-derived node titles so older clipped labels become whole. */
  private normalizeNodeTitles(): void {
    let changed = false
    for (const node of this.data.nodes) {
      if ((node.kind ?? 'task') === 'artifact' || !node.prompt.trim()) continue
      const fullTitle = deriveTaskTitle(node.prompt)
      if (fullTitle && fullTitle !== node.title) {
        node.title = fullTitle
        changed = true
      }
    }
    if (changed) this.data.nodes = [...this.data.nodes]
  }

  private persistSoon(): void {
    if (this.saveTimer) return
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      this.persist()
    }, 80)
  }

  persist(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
      this.saveTimer = null
    }
    const payload = {
      sessions: this.data.sessions,
      nodes: this.data.nodes,
      revision: this.data.revision,
    }
    const temp = `${this.file}.${process.pid}.tmp`
    fs.writeFileSync(temp, `${JSON.stringify(payload, null, 2)}\n`)
    fs.renameSync(temp, this.file)
  }

  setRuntime(patch: Partial<RuntimeInfo>): void {
    this.data.runtime = { ...this.data.runtime, ...patch }
    this.notify()
  }

  pendingApprovals(): ApprovalRequest[] {
    return this.data.runtime.pendingApprovals
  }

  addApproval(approval: ApprovalRequest): void {
    this.data.runtime = {
      ...this.data.runtime,
      pendingApprovals: [
        ...this.data.runtime.pendingApprovals.filter((item) => item.id !== approval.id),
        approval,
      ],
    }
    this.notify()
  }

  removeApproval(id: string): void {
    this.data.runtime = {
      ...this.data.runtime,
      pendingApprovals: this.data.runtime.pendingApprovals.filter((item) => item.id !== id),
    }
    this.notify()
  }

  /** Resolve the tree that owns a main or fork DSH session. */
  private sessionForDshSession(dshSessionId: string): SessionRecord | undefined {
    const direct = this.data.sessions.find((session) => session.dshSessionId === dshSessionId)
    if (direct) return direct
    const node = this.data.nodes.find((item) => item.execDshSessionId === dshSessionId)
    return node ? this.data.sessions.find((session) => session.id === node.sessionId) : undefined
  }

  /** True when the user chose "Always allow" for this tree and scope before. */
  isApprovalAutoAllowed(dshSessionId: string, toolName: string, reason: string): boolean {
    const session = this.sessionForDshSession(dshSessionId)
    if (!session || !session.autoApprovals?.length) return false
    return session.autoApprovals.includes(approvalRuleKey(toolName, reason))
  }

  /** Remember an "Always allow" rule on the tree that owns this DSH session. */
  allowApprovalAlways(approval: ApprovalRequest): { session: SessionRecord; rule: string } | null {
    const session = this.sessionForDshSession(approval.sessionId)
    if (!session) return null
    const rule = approvalRuleKey(approval.toolName, approval.reason)
    const current = session.autoApprovals ?? []
    if (!current.includes(rule)) {
      session.autoApprovals = [...current, rule]
      this.data.sessions = [...this.data.sessions]
      this.notify()
    }
    return { session, rule }
  }

  sessionsFor(sessionId: string): TaskNode[] {
    return this.data.nodes.filter((node) => node.sessionId === sessionId)
  }

  latestNode(sessionId: string): TaskNode | undefined {
    const nodes = this.sessionsFor(sessionId)
    return nodes.at(-1)
  }

  /** The latest human/agent prompt-like node; result nodes are side branches. */
  latestTaskNode(sessionId: string): TaskNode | undefined {
    const nodes = this.sessionsFor(sessionId)
    for (let index = nodes.length - 1; index >= 0; index -= 1) {
      if ((nodes[index].kind ?? 'task') !== 'artifact') return nodes[index]
    }
    return undefined
  }

  hasActiveTask(sessionId: string): boolean {
    return this.sessionsFor(sessionId).some(
      (node) => node.status === 'queued' || node.status === 'running',
    )
  }

  createTask(input: {
    prompt: string
    mode: 'inherit' | 'new'
    sessionId?: string | null
    references?: ReferenceFile[]
  }): { session: SessionRecord; node: TaskNode } {
    const prompt = input.prompt.trim()
    if (!prompt) throw new HttpError(400, 'Prompt cannot be empty.')
    if (prompt.length > 24000) throw new HttpError(400, 'Prompt is too long (24k characters max).')

    const now = new Date().toISOString()
    let session: SessionRecord | undefined

    if (input.mode === 'inherit') {
      session = this.data.sessions.find((item) => item.id === input.sessionId)
      if (!session) throw new HttpError(404, 'The selected session no longer exists.')
      if (session.archivedAt) {
        throw new HttpError(409, 'This tree is archived. Restore it before adding tasks.')
      }
      // An imported tree starts empty but already owns its forked chat; its
      // first task becomes the root node instead of requiring a prior task.
      // An empty tree created with the New tree button gets its title from
      // that first task, matching prompts that start a tree directly.
      if (this.sessionsFor(session.id).length === 0 && session.title === NEW_TREE_TITLE) {
        session.title = deriveSessionTitle(prompt)
      }
    } else {
      session = {
        id: `sess_${randomUUID().slice(0, 12)}`,
        dshSessionId: `session-${randomUUID()}`,
        title: deriveSessionTitle(prompt),
        createdAt: now,
        updatedAt: now,
      }
      this.data.sessions.push(session)
    }

    const previous = this.latestTaskNode(session.id)
    const node: TaskNode = {
      id: `task_${randomUUID().slice(0, 12)}`,
      sessionId: session.id,
      parentId: input.mode === 'inherit' ? previous?.id ?? null : null,
      title: deriveTaskTitle(prompt),
      prompt,
      kind: 'task',
      author: 'human',
      status: 'queued',
      result: '',
      error: null,
      createdAt: now,
      updatedAt: now,
      startedAt: null,
      completedAt: null,
      dshMessageId: null,
      finishReason: null,
      durationMs: null,
      todos: [],
      activity: [],
      ...(input.references && input.references.length > 0
        ? { references: input.references }
        : {}),
    }
    session.updatedAt = now
    this.data.sessions = [...this.data.sessions]
    this.data.nodes = [...this.data.nodes, node]
    this.normalizeSessionTitles()
    this.notify()
    return { session, node }
  }

  /**
   * Create an empty tree without calling the model. Its DSH/Cohub chat is
   * created lazily when the first task or note is sent to the tree.
   */
  createEmptySession(input: { title?: string } = {}): { session: SessionRecord } {
    const now = new Date().toISOString()
    const title = stripMarkdown(input.title ?? '').slice(0, 120).trim() || NEW_TREE_TITLE
    const session: SessionRecord = {
      id: `sess_${randomUUID().slice(0, 12)}`,
      dshSessionId: `session-${randomUUID()}`,
      title,
      createdAt: now,
      updatedAt: now,
    }
    this.data.sessions = [...this.data.sessions, session]
    this.notify()
    return { session }
  }

  /**
   * Register a tree whose main chat was forked from an existing platform chat.
   * The bridge has already created the chat and mapped it to `dshSessionId`;
   * the tree starts empty so the first task continues directly in that chat.
   */
  importSession(input: { dshSessionId: string; title: string }): { session: SessionRecord } {
    const dshSessionId = input.dshSessionId.trim()
    if (!dshSessionId) throw new HttpError(400, 'A forked chat session id is required.')
    if (this.data.sessions.some((session) => session.dshSessionId === dshSessionId)) {
      throw new HttpError(409, 'This Cohub chat is already attached to a tree.')
    }
    const title = stripMarkdown(input.title).slice(0, 120).trim() || 'Forked Cohub chat'
    const now = new Date().toISOString()
    const session: SessionRecord = {
      id: `sess_${randomUUID().slice(0, 12)}`,
      dshSessionId,
      title,
      createdAt: now,
      updatedAt: now,
    }
    this.data.sessions = [...this.data.sessions, session]
    this.notify()
    return { session }
  }

  private resolveMapParent(
    session: SessionRecord,
    parentId: string | null | undefined,
  ): TaskNode | null {
    if (parentId === undefined) return this.latestNode(session.id) ?? null
    if (parentId === null) return null
    const parent = this.nodeById(parentId)
    if (!parent) throw new HttpError(404, 'The parent node no longer exists.')
    if (parent.sessionId !== session.id) {
      throw new HttpError(400, 'The parent node belongs to a different tree.')
    }
    return parent
  }

  /**
   * A human can drop a node into the map. `thought` nodes are free mind-map
   * nodes that never call the model; `note` nodes are queued for the agent to
   * read at their position in the tree.
   */
  createMapNode(input: {
    sessionId?: string | null
    parentId?: string | null
    content: string
    mode: 'thought' | 'agent'
    references?: ReferenceFile[]
  }): { session: SessionRecord; node: TaskNode } {
    const content = input.content.trim()
    if (!content) throw new HttpError(400, 'Node content cannot be empty.')
    if (content.length > 24000)
      throw new HttpError(400, 'Node content is too long (24k characters max).')

    let session: SessionRecord | undefined
    if (typeof input.parentId === 'string') {
      const parent = this.nodeById(input.parentId)
      if (!parent) throw new HttpError(404, 'The parent node no longer exists.')
      session = this.data.sessions.find((item) => item.id === parent.sessionId)
      if (input.sessionId && input.sessionId !== parent.sessionId) {
        throw new HttpError(400, 'The parent node belongs to a different tree.')
      }
    } else if (input.sessionId) {
      session = this.data.sessions.find((item) => item.id === input.sessionId)
    }
    if (!session) throw new HttpError(404, 'The selected session no longer exists.')
    if (session.archivedAt) {
      throw new HttpError(409, 'This tree is archived. Restore it before adding nodes.')
    }

    const now = new Date().toISOString()
    const parent = this.resolveMapParent(session, input.parentId)
    const isThought = input.mode === 'thought'
    const node: TaskNode = {
      id: `${isThought ? 'thought' : 'note'}_${randomUUID().slice(0, 12)}`,
      sessionId: session.id,
      parentId: parent?.id ?? null,
      title: deriveTaskTitle(content),
      prompt: content,
      kind: isThought ? 'thought' : 'note',
      author: 'human',
      status: isThought ? 'done' : 'queued',
      result: '',
      error: null,
      createdAt: now,
      updatedAt: now,
      startedAt: null,
      completedAt: isThought ? now : null,
      dshMessageId: null,
      finishReason: isThought ? 'thought' : null,
      durationMs: null,
      todos: [],
      activity: [],
      ...(input.references && input.references.length > 0
        ? { references: input.references }
        : {}),
    }
    session.updatedAt = now
    this.data.sessions = [...this.data.sessions]
    this.data.nodes = [...this.data.nodes, node]
    this.normalizeSessionTitles()
    this.notify()
    return { session, node }
  }

  /**
   * Apply `magic-expand` blocks: add agent-written thought nodes under existing
   * paths of another tree without running any task. Used by completed results
   * and by the one-time startup migration for results saved before the protocol.
   */
  applyTreeExpansions(expansions: TreeExpansionSpec[], notify = true): TaskNode[] {
    const added: TaskNode[] = []
    const touchedSessions = new Set<string>()
    const baseTime = Date.now()
    const collapsed = collapseTreeExpansions(expansions).expansions
    for (const expansion of collapsed) {
      const activeSessions = this.data.sessions.filter((session) => !session.archivedAt)
      const treeTitle = stripMarkdown(expansion.tree).trim().toLowerCase()
      const session =
        activeSessions.find((item) => item.id === expansion.tree) ??
        activeSessions.find(
          (item) => stripMarkdown(item.title).trim().toLowerCase() === treeTitle,
        )
      if (!session) continue
      const treeNodes = this.data.nodes.filter((node) => node.sessionId === session.id)
      const titleOf = (node: TaskNode) => stripMarkdown(node.title).trim()
      const segments = expansion.parentPath
        .map((part) => stripMarkdown(part).trim())
        .filter(Boolean)
      if (segments.length === 0) continue
      let parent: TaskNode | null = null
      let fullMatch = true
      for (const segment of segments) {
        const candidates = treeNodes.filter(
          (node) =>
            (parent ? node.parentId === parent.id : node.parentId === null) &&
            titleOf(node).toLowerCase() === segment.toLowerCase(),
        )
        if (candidates.length !== 1) {
          fullMatch = false
          break
        }
        parent = candidates[0]
      }
      if (!fullMatch) {
        const last = segments[segments.length - 1]
        const candidates = treeNodes.filter(
          (node) => titleOf(node).toLowerCase() === last.toLowerCase(),
        )
        if (candidates.length !== 1) continue
        parent = candidates[0]
      }
      if (!parent) continue
      const addedForTree: TaskNode[] = []
      const existsTitle = (parentId: string, title: string) =>
        this.data.nodes.some(
          (node) =>
            node.sessionId === session.id &&
            node.parentId === parentId &&
            ((node.kind ?? 'task') === 'thought' || isPrintedNote(node)) &&
            titleOf(node).toLowerCase() === title.toLowerCase(),
        ) ||
        addedForTree.some(
          (node) =>
            node.parentId === parentId &&
            titleOf(node).toLowerCase() === title.toLowerCase(),
        )
      const addSpecs = (parentId: string, specs: ExpandedNodeSpec[]) => {
        for (const spec of specs) {
          if (added.length >= MAX_EXPANSION_NODES_PER_RESULT + 1) return
          const title = stripMarkdown(spec.title).trim().slice(0, 120)
          if (!title || existsTitle(parentId, title)) continue
          const stamp = new Date(baseTime + added.length).toISOString()
          const groupedBody =
            spec.groupedCount !== undefined && typeof spec.body === 'string'
              ? spec.body.trim()
              : ''
          const grouped = groupedBody.length > 0
          const node: TaskNode = {
            id: `${grouped ? 'note' : 'thought'}_${randomUUID().slice(0, 12)}`,
            sessionId: session.id,
            parentId,
            title,
            prompt: title,
            kind: grouped ? 'note' : 'thought',
            author: 'agent',
            status: 'done',
            result: groupedBody,
            error: null,
            createdAt: stamp,
            updatedAt: stamp,
            startedAt: null,
            completedAt: stamp,
            dshMessageId: null,
            finishReason: grouped ? 'note' : 'thought',
            durationMs: null,
            todos: [],
            activity: [],
          }
          added.push(node)
          addedForTree.push(node)
          touchedSessions.add(session.id)
          addSpecs(node.id, spec.children)
        }
      }
      addSpecs(parent.id, expansion.nodes)
    }
    if (added.length > 0) {
      const now = new Date().toISOString()
      this.data.nodes = [...this.data.nodes, ...added]
      this.data.sessions = this.data.sessions.map((session) =>
        touchedSessions.has(session.id) ? { ...session, updatedAt: now } : session,
      )
      if (notify) this.notify()
    }
    return added
  }

  /**
   * `magic-notes` bullets become compact note nodes attached under the node
   * whose result printed them. They are output only — never queued or run.
   */
  addPrintedNotes(parentId: string, specs: ExpandedNodeSpec[]): TaskNode[] {
    const parent = this.nodeById(parentId)
    if (!parent || specs.length === 0 || isPrintedNote(parent)) return []
    // Count only contiguous agent-note descendants, never a child task's notes.
    const existing = new Set([parentId])
    let remaining = MAX_PRINTED_NOTES
    for (const id of existing) {
      for (const node of this.data.nodes) {
        if (node.parentId !== id || !isPrintedNote(node) || existing.has(node.id)) continue
        existing.add(node.id)
        if (--remaining === 0) return []
      }
    }
    const added: TaskNode[] = []
    const baseTime = Date.now()
    const titleOf = (node: TaskNode) => stripMarkdown(node.title).trim().toLowerCase()
    const exists = (nodeParentId: string, title: string) =>
      this.data.nodes.some(
        (node) =>
          node.sessionId === parent.sessionId &&
          node.parentId === nodeParentId &&
          isPrintedNote(node) &&
          titleOf(node) === title.toLowerCase(),
      ) ||
      added.some(
        (node) =>
          node.parentId === nodeParentId && titleOf(node) === title.toLowerCase(),
      )
    const addSpecs = (nodeParentId: string, list: ExpandedNodeSpec[]) => {
      for (const spec of list) {
        if (added.length >= remaining) return
        const title = stripMarkdown(spec.title).trim().slice(0, 120)
        if (!title || exists(nodeParentId, title)) continue
        const stamp = new Date(baseTime + added.length).toISOString()
        const groupedBody =
          spec.groupedCount !== undefined && typeof spec.body === 'string'
            ? spec.body.trim()
            : ''
        const node: TaskNode = {
          id: `note_${randomUUID().slice(0, 12)}`,
          sessionId: parent.sessionId,
          parentId: nodeParentId,
          title,
          prompt: title,
          kind: 'note',
          author: 'agent',
          status: 'done',
          result: groupedBody,
          error: null,
          createdAt: stamp,
          updatedAt: stamp,
          startedAt: null,
          completedAt: stamp,
          dshMessageId: null,
          finishReason: 'note',
          durationMs: null,
          todos: [],
          activity: [],
        }
        added.push(node)
        addSpecs(node.id, spec.children)
      }
    }
    addSpecs(parentId, specs)
    if (added.length === 0) return []
    const now = new Date().toISOString()
    this.data.nodes = [...this.data.nodes, ...added]
    this.data.sessions = this.data.sessions.map((session) =>
      session.id === parent.sessionId ? { ...session, updatedAt: now } : session,
    )
    this.notify()
    return added
  }

  /** Lift existing magic-expand blocks in saved results on boot. */
  private migrateTreeExpansions(): void {
    if (
      !this.data.nodes.some(
        (node) => typeof node.result === 'string' && node.result.includes('magic-expand'),
      )
    ) {
      return
    }
    for (const node of [...this.data.nodes]) {
      if (typeof node.result !== 'string' || !node.result.includes('magic-expand')) continue
      const extracted = extractTreeExpansions(node.result)
      if (extracted.expansions.length === 0) continue
      const added = this.applyTreeExpansions(extracted.expansions, false)
      if (added.length === 0) continue
      node.result = extracted.text.trim()
    }
  }

  /** Human note for the agent; appends to the tip unless a parent is given. */
  createNote(input: {
    sessionId: string
    content: string
    parentId?: string | null
    references?: ReferenceFile[]
  }): {
    session: SessionRecord
    node: TaskNode
  } {
    return this.createMapNode({
      sessionId: input.sessionId,
      parentId: input.parentId,
      content: input.content,
      mode: 'agent',
      references: input.references,
    })
  }

  /** Free mind-map node with no agent response. */
  createThought(input: { sessionId?: string | null; parentId?: string | null; content: string }): {
    session: SessionRecord
    node: TaskNode
  } {
    return this.createMapNode({ ...input, mode: 'thought' })
  }

  /** Promote an existing free thought into an agent note at the same tree position. */
  queueNodeForAgent(id: string): { session: SessionRecord; node: TaskNode } {
    const node = this.nodeById(id)
    if (!node) throw new HttpError(404, 'Node not found.')
    if ((node.kind ?? 'task') !== 'thought') {
      throw new HttpError(409, 'Only free thought nodes can be sent to the agent.')
    }
    const session = this.data.sessions.find((item) => item.id === node.sessionId)
    if (!session) throw new HttpError(404, 'The selected session no longer exists.')
    if (session.archivedAt) {
      throw new HttpError(409, 'This tree is archived. Restore it before asking the agent.')
    }
    const updated = this.updateNode(id, {
      kind: 'note',
      status: 'queued',
      result: '',
      error: null,
      startedAt: null,
      completedAt: null,
      dshMessageId: null,
      finishReason: null,
      durationMs: null,
      todos: [],
      activity: [],
      summary: undefined,
      outcome: undefined,
      resultReadAt: undefined,
      lastResponseAt: undefined,
      needsReevaluation: false,
      resumeRequested: undefined,
      resumeReason: undefined,
    })
    return { session, node: updated }
  }

  /**
   * Edit any node's human input. Drafts (thoughts and queued notes) are updated
   * in place. Nodes that have already been evaluated keep their old result but
   * are flagged as stale; passing `reevaluate` re-queues the same node with the
   * revised input so the agent can evaluate the new wording in tree context.
   */
  updateNodeContent(
    id: string,
    input: { content: string; reevaluate?: boolean },
  ): { session: SessionRecord; node: TaskNode } {
    const content = input.content.trim()
    if (!content) throw new HttpError(400, 'Node content cannot be empty.')
    if (content.length > 24000)
      throw new HttpError(400, 'Node content is too long (24k characters max).')
    const node = this.nodeById(id)
    if (!node) throw new HttpError(404, 'Node not found.')
    const kind = node.kind ?? 'task'
    if (kind === 'artifact') {
      throw new HttpError(409, 'Result table nodes do not have an editable input.')
    }
    const session = this.data.sessions.find((item) => item.id === node.sessionId)
    if (!session) throw new HttpError(404, 'The selected session no longer exists.')
    if (session.archivedAt) {
      throw new HttpError(409, 'This tree is archived. Restore it before editing its nodes.')
    }
    const reevaluate = input.reevaluate === true
    const wording = { prompt: content, title: deriveTaskTitle(content) }

    if (kind === 'thought') {
      const updated = this.updateNode(id, { ...wording, needsReevaluation: false })
      if (reevaluate) return this.queueNodeForAgent(id)
      return { session, node: updated }
    }

    if (node.status === 'queued') {
      return { session, node: this.updateNode(id, { ...wording, needsReevaluation: false }) }
    }

    if (node.status === 'running') {
      if (reevaluate) {
        throw new HttpError(409, 'Wait for the current run to finish before re-evaluating.')
      }
      return { session, node: this.updateNode(id, { ...wording, needsReevaluation: true }) }
    }

    if (!reevaluate) {
      return { session, node: this.updateNode(id, { ...wording, needsReevaluation: true }) }
    }

    const updated = this.updateNode(id, {
      ...wording,
      status: 'queued',
      execModel: undefined,
      result: '',
      error: null,
      startedAt: null,
      completedAt: null,
      dshMessageId: null,
      finishReason: null,
      durationMs: null,
      todos: [],
      activity: [],
      summary: undefined,
      outcome: undefined,
      resultReadAt: undefined,
      lastResponseAt: undefined,
      needsReevaluation: false,
      inputRevision: (node.inputRevision ?? 0) + 1,
      resumeRequested: undefined,
      resumeReason: undefined,
    })
    return { session, node: updated }
  }

  /**
   * Stop a queued or running task at the user's request. Partial output,
   * activity, todos, and the execution session are preserved so the node can
   * be resumed later; `finishReason: 'stopped'` distinguishes this from a
   * runtime failure or a server-restart interruption.
   */
  stopNode(id: string): { session: SessionRecord; node: TaskNode } {
    const node = this.nodeById(id)
    if (!node) throw new HttpError(404, 'Node not found.')
    const kind = node.kind ?? 'task'
    if (kind === 'artifact') {
      throw new HttpError(409, 'Result table nodes cannot be stopped.')
    }
    if (kind === 'thought') {
      throw new HttpError(409, 'Free thought nodes cannot be stopped.')
    }
    if (node.status !== 'queued' && node.status !== 'running') {
      throw new HttpError(409, 'Only queued or running tasks can be stopped.')
    }
    const session = this.data.sessions.find((item) => item.id === node.sessionId)
    if (!session) throw new HttpError(404, 'The selected session no longer exists.')
    const now = new Date().toISOString()
    const durationMs =
      node.status === 'running' && node.startedAt
        ? Math.max(0, Date.parse(now) - Date.parse(node.startedAt))
        : null
    const updated = this.updateNode(id, {
      status: 'cancelled',
      finishReason: 'stopped',
      error: null,
      completedAt: now,
      durationMs,
      resumeRequested: undefined,
      resumeReason: undefined,
      needsReevaluation: false,
    })
    return { session, node: updated }
  }

  /**
   * Resume a task the user stopped. A run that had already started continues
   * from its preserved partial progress and execution session; a task stopped
   * while still queued simply rejoins the queue. Interrupted nodes keep their
   * existing explicit Continue flow.
   */
  resumeNode(id: string): { session: SessionRecord; node: TaskNode } {
    const node = this.nodeById(id)
    if (!node) throw new HttpError(404, 'Node not found.')
    const kind = node.kind ?? 'task'
    if (kind === 'artifact') {
      throw new HttpError(409, 'Result table nodes cannot be resumed.')
    }
    if (kind === 'thought') {
      throw new HttpError(409, 'Free thought nodes cannot be resumed.')
    }
    if (node.status !== 'cancelled') {
      throw new HttpError(409, 'Only stopped or interrupted nodes can be resumed.')
    }
    if (node.finishReason === 'interrupted' || isInterruptedNode(node)) {
      return this.continueInterruptedNode(id)
    }
    if (node.finishReason !== 'stopped') {
      throw new HttpError(409, 'Only stopped or interrupted nodes can be resumed.')
    }
    const session = this.data.sessions.find((item) => item.id === node.sessionId)
    if (!session) throw new HttpError(404, 'The selected session no longer exists.')
    if (session.archivedAt) {
      throw new HttpError(409, 'This tree is archived. Restore it before resuming a node.')
    }
    const started =
      node.startedAt !== null ||
      Boolean(node.execDshSessionId) ||
      Boolean(node.result.trim()) ||
      node.activity.length > 0 ||
      node.todos.length > 0
    const patch: Partial<TaskNode> = started
      ? continuationPatch('stopped')
      : {
          status: 'queued',
          resumeRequested: undefined,
          resumeReason: undefined,
          error: null,
          finishReason: null,
          completedAt: null,
          startedAt: null,
          durationMs: null,
          dshMessageId: null,
          needsReevaluation: false,
        }
    const updated = this.updateNode(id, patch)
    return { session, node: updated }
  }

  /**
   * Queue an interrupted node to continue from its preserved progress and its
   * previous execution session. Partial output, activity, todos, and the DSH
   * session that held the work stay intact so the agent can pick up where it
   * stopped after a server restart.
   */
  continueInterruptedNode(id: string): { session: SessionRecord; node: TaskNode } {
    const node = this.nodeById(id)
    if (!node) throw new HttpError(404, 'Node not found.')
    const kind = node.kind ?? 'task'
    if (kind === 'artifact') {
      throw new HttpError(409, 'Result table nodes cannot be continued.')
    }
    if (kind === 'thought') {
      throw new HttpError(409, 'Free thought nodes cannot be continued.')
    }
    const interrupted =
      (node.status === 'cancelled' || node.status === 'error') &&
      (node.finishReason === 'interrupted' || isInterruptedNode(node))
    if (!interrupted) {
      throw new HttpError(409, 'Only interrupted nodes can be continued.')
    }
    const session = this.data.sessions.find((item) => item.id === node.sessionId)
    if (!session) throw new HttpError(404, 'The selected session no longer exists.')
    if (session.archivedAt) {
      throw new HttpError(409, 'This tree is archived. Restore it before continuing a node.')
    }
    const updated = this.updateNode(id, continuationPatch())
    return { session, node: updated }
  }

  /**
   * Re-queue a failed node with the same input and tree position. Execution
   * clears the previous error, summaries, todos, activity, and stale result
   * metadata so the retried run starts clean. Interrupted nodes are continued
   * instead of restarted from scratch.
   */
  retryFailedNode(id: string): { session: SessionRecord; node: TaskNode } {
    const node = this.nodeById(id)
    if (!node) throw new HttpError(404, 'Node not found.')
    const kind = node.kind ?? 'task'
    if (kind === 'artifact') {
      throw new HttpError(409, 'Result table nodes cannot be retried.')
    }
    if (kind === 'thought') {
      throw new HttpError(409, 'Free thought nodes cannot be retried.')
    }
    const interrupted =
      (node.status === 'cancelled' || node.status === 'error') &&
      (node.finishReason === 'interrupted' || isInterruptedNode(node))
    if (interrupted) return this.continueInterruptedNode(id)
    if (node.status !== 'error') {
      throw new HttpError(409, 'Only failed or interrupted nodes can be retried.')
    }
    const session = this.data.sessions.find((item) => item.id === node.sessionId)
    if (!session) throw new HttpError(404, 'The selected session no longer exists.')
    if (session.archivedAt) {
      throw new HttpError(409, 'This tree is archived. Restore it before retrying a node.')
    }
    const updated = this.updateNode(id, {
      status: 'queued',
      result: '',
      error: null,
      startedAt: null,
      completedAt: null,
      dshMessageId: null,
      finishReason: null,
      durationMs: null,
      todos: [],
      activity: [],
      summary: undefined,
      outcome: undefined,
      resultReadAt: undefined,
      lastResponseAt: undefined,
      needsReevaluation: false,
      resumeRequested: undefined,
      resumeReason: undefined,
      forked: undefined,
      execDshSessionId: undefined,
      execModel: undefined,
    })
    return { session, node: updated }
  }

  /**
   * Hide any tree from the active forest without touching its nodes. Running
   * turns are allowed to finish, while queued nodes wait until the tree is
   * restored (the scheduler skips archived sessions).
   */
  archiveSession(id: string): SessionRecord {
    const session = this.data.sessions.find((item) => item.id === id)
    if (!session) throw new HttpError(404, 'Tree not found.')
    if (session.archivedAt) return session
    session.archivedAt = new Date().toISOString()
    this.data.sessions = [...this.data.sessions]
    this.notify()
    return session
  }

  /** Rename a tree without changing its nodes, DSH session, or activity order. */
  renameSession(id: string, title: string): SessionRecord {
    const session = this.data.sessions.find((item) => item.id === id)
    if (!session) throw new HttpError(404, 'Tree not found.')
    const clean = stripMarkdown(title)
    if (!clean) throw new HttpError(400, 'Tree title cannot be empty.')
    if (clean.length > 120) throw new HttpError(400, 'Tree title is too long (120 characters max).')
    if (session.title === clean) return session
    session.title = clean
    this.data.sessions = [...this.data.sessions]
    this.notify()
    return session
  }

  /** Bring an archived tree back into the active forest, resuming its queued nodes. */
  restoreSession(id: string): SessionRecord {
    const session = this.data.sessions.find((item) => item.id === id)
    if (!session) throw new HttpError(404, 'Tree not found.')
    if (!session.archivedAt) return session
    delete session.archivedAt
    this.data.sessions = [...this.data.sessions]
    this.notify()
    return session
  }

  /** Clear the unread marker once a person has opened the node's result. */
  markResultRead(id: string): { session: SessionRecord; node: TaskNode } {
    const node = this.nodeById(id)
    if (!node) throw new HttpError(404, 'Node not found.')
    const session = this.data.sessions.find((item) => item.id === node.sessionId)
    if (!session) throw new HttpError(404, 'The selected session no longer exists.')
    if (node.resultReadAt !== null) return { session, node }
    const updated = this.updateNode(id, { resultReadAt: new Date().toISOString() })
    return { session, node: updated }
  }

  /** Turn agent-marked tables and links into first-class result nodes linked from a task. */
  addArtifacts(parentId: string, artifacts: NodeArtifact[]): TaskNode[] {
    if (artifacts.length === 0) return []
    const parent = this.nodeById(parentId)
    if (!parent) throw new HttpError(404, 'Task not found.')
    const now = new Date().toISOString()
    const nodes = artifacts.map((artifact) => ({
      id: `result_${randomUUID().slice(0, 12)}`,
      sessionId: parent.sessionId,
      parentId: parent.id,
      title: artifact.title,
      prompt: '',
      kind: 'artifact' as const,
      author: 'agent' as const,
      status: 'done' as const,
      result: '',
      error: null,
      createdAt: now,
      updatedAt: now,
      startedAt: null,
      completedAt: now,
      dshMessageId: null,
      finishReason: 'artifact',
      durationMs: null,
      todos: [],
      activity: [],
      artifact,
      summary: artifact.title,
      outcome:
        artifact.kind === 'link'
          ? artifact.url
          : `${artifact.rows.length} rows × ${artifact.columns.length} columns`,
      resultReadAt: null,
    }))
    this.data.nodes = [...this.data.nodes, ...nodes]
    const session = this.data.sessions.find((item) => item.id === parent.sessionId)
    if (session) session.updatedAt = now
    this.notify()
    return nodes
  }

  /** Late costs must not change the node status, completion time or tree order. */
  recordTurnCost(id: string, cost?: TurnCost): void {
    if (!cost || typeof cost.turnId !== 'string' || !cost.turnId.trim() ||
        !Number.isFinite(cost.usd) || cost.usd < 0) return
    const node = this.nodeById(id)
    if (!node || this.data.nodes.some((n) => n.turnCosts?.some((c) => c.turnId === cost.turnId))) return
    const turnCosts = [...(node.turnCosts ?? []), { turnId: cost.turnId, usd: cost.usd }]
    this.data.nodes = this.data.nodes.map((n) => n === node ? { ...node, turnCosts } : n)
    this.notify()
  }

  /** Historic chats can contain forked history and repeated prompts. Never guess. */
  restoreTurnCosts(sessionId: string, costs: HistoricalTurnCost[]): void {
    const candidates = this.data.nodes.filter((node) =>
      node.execDshSessionId === sessionId && node.startedAt && node.completedAt &&
      TERMINAL.includes(node.status) && node.kind !== 'artifact' && node.kind !== 'thought',
    )
    for (const cost of costs) {
      if (!cost || typeof cost.prompt !== 'string') continue
      const start = Date.parse(cost.startedAt)
      const end = Date.parse(cost.completedAt)
      if (!(start <= end)) continue
      const matches = candidates.filter((node) => node.prompt.trim() === cost.prompt &&
        Date.parse(node.startedAt!) <= start && end <= Date.parse(node.completedAt!))
      if (matches.length === 1) this.recordTurnCost(matches[0].id, cost)
    }
  }

  updateNode(id: string, patch: Partial<TaskNode>, notify = true): TaskNode {
    const index = this.data.nodes.findIndex((node) => node.id === id)
    if (index < 0) throw new HttpError(404, 'Task not found.')
    const node = this.data.nodes[index]
    const updated: TaskNode = {
      ...node,
      ...patch,
      updatedAt: patch.updatedAt ?? new Date().toISOString(),
    }
    if (
      (updated.status === 'done' || updated.status === 'error' || updated.status === 'cancelled') &&
      node.status !== updated.status
    ) {
      updated.completedAt = patch.completedAt ?? new Date().toISOString()
      if (updated.startedAt) {
        updated.durationMs =
          patch.durationMs ?? Math.max(0, Date.parse(updated.completedAt) - Date.parse(updated.startedAt))
      }
    }
    this.data.nodes = [...this.data.nodes.slice(0, index), updated, ...this.data.nodes.slice(index + 1)]
    const session = this.data.sessions.find((item) => item.id === updated.sessionId)
    if (session) session.updatedAt = updated.updatedAt
    if (notify) this.notify()
    return updated
  }

  /**
   * Delete only this node. Child nodes are kept and reattached to the deleted
   * node's parent so their work and any running turns stay intact. A running
   * task must be stopped first so its in-flight DSH turn is not left writing
   * to a removed node.
   */
  deleteNode(id: string): { removedIds: string[]; reparentedIds: string[] } {
    const target = this.nodeById(id)
    if (!target) throw new HttpError(404, 'Task not found.')
    if (target.status === 'running') {
      throw new HttpError(409, 'Stop the running task before deleting this node.')
    }
    const now = new Date().toISOString()
    const parentId = target.parentId
    const reparentedIds: string[] = []
    this.data.nodes = this.data.nodes
      .filter((node) => node.id !== id)
      .map((node) => {
        if (node.parentId !== id) return node
        reparentedIds.push(node.id)
        return { ...node, parentId, updatedAt: now }
      })
    const session = this.data.sessions.find((item) => item.id === target.sessionId)
    if (session) session.updatedAt = now
    this.notify()
    return { removedIds: [id], reparentedIds }
  }

  nodeById(id: string): TaskNode | undefined {
    return this.data.nodes.find((node) => node.id === id)
  }

  setTaskError(id: string, message: string, finishReason?: string): void {
    this.updateNode(id, {
      status: 'error',
      error: message,
      finishReason: finishReason ?? 'error',
      completedAt: new Date().toISOString(),
      resumeRequested: undefined,
      resumeReason: undefined,
    })
  }

  /**
   * Called on graceful shutdown. In-flight runs are preserved as queued
   * continuations (not failed or cancelled) so the next process can pick them
   * up automatically. Queued work is already persisted and stays queued.
   */
  markInterrupted(): void {
    let changed = false
    for (const node of this.data.nodes) {
      if (TERMINAL.includes(node.status)) continue
      if (node.status === 'running') {
        node.status = 'queued'
        node.resumeRequested = true
        node.resumeReason = 'restart'
        node.error = null
        node.finishReason = null
        node.completedAt = null
        node.startedAt = null
        node.durationMs = null
        node.dshMessageId = null
        node.needsReevaluation = false
        node.updatedAt = new Date().toISOString()
        changed = true
      }
    }
    if (changed) this.data.nodes = [...this.data.nodes]
    this.notify()
  }

  /**
   * Startup repair. A running task found in persisted state was cut off by a
   * stop/crash, so it becomes a queued continuation instead of a failure.
   * Queued tasks and notes simply stay queued; archived trees stay paused.
   */
  private normalizeInterrupted(): void {
    let changed = false
    for (const node of this.data.nodes) {
      if (!TERMINAL.includes(node.status)) {
        if (node.status === 'running') {
          Object.assign(node, continuationPatch())
          changed = true
        }
        // Queued work (including notes and paused archived trees) stays
        // queued for the map scheduler after restart.
      } else if (node.status === 'error' && isInterruptedNode(node)) {
        // Heal legacy state written before server-stopped runs were separated
        // from real failures. These stay available for an explicit Continue.
        node.status = 'cancelled'
        node.error = node.error ?? INTERRUPTED_ERROR
        node.finishReason = 'interrupted'
        node.resumeRequested = undefined
        changed = true
      }
    }
    if (changed) this.data.nodes = [...this.data.nodes]
  }

  clear(): void {
    this.data.sessions = []
    this.data.nodes = []
    this.notify()
  }
}

export class HttpError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
    this.name = 'HttpError'
  }
}
