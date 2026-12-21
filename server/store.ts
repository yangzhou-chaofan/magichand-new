import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type {
  ApprovalRequest,
  ForestState,
  RuntimeInfo,
  SessionRecord,
  TableArtifact,
  TaskNode,
} from '../shared/types'
import { deriveSessionTitle, deriveTaskTitle, stripMarkdown } from '../shared/title'
import { approvalRuleKey } from './approvals'

const TERMINAL: TaskNode['status'][] = ['done', 'error', 'cancelled']

export const INTERRUPTED_ERROR =
  'Interrupted when the local server stopped before this task finished.'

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
    try {
      if (fs.existsSync(file)) {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Pick<
          ForestState,
          'sessions' | 'nodes'
        >
        if (Array.isArray(parsed.sessions) && Array.isArray(parsed.nodes)) loaded = parsed
      }
    } catch (error) {
      console.error('[magichand] could not read state; starting clean:', error)
    }
    const base = loaded ?? seed?.() ?? { sessions: [], nodes: [] }
    this.data = {
      sessions: base.sessions,
      nodes: base.nodes,
      runtime,
      revision: 1,
    }
    this.normalizeInterrupted()
    this.applyRecoveries()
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
    const payload = { sessions: this.data.sessions, nodes: this.data.nodes }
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
    }
    session.updatedAt = now
    this.data.sessions = [...this.data.sessions]
    this.data.nodes = [...this.data.nodes, node]
    this.normalizeSessionTitles()
    this.notify()
    return { session, node }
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
    }
    session.updatedAt = now
    this.data.sessions = [...this.data.sessions]
    this.data.nodes = [...this.data.nodes, node]
    this.normalizeSessionTitles()
    this.notify()
    return { session, node }
  }

  /** Human note for the agent; appends to the tip unless a parent is given. */
  createNote(input: { sessionId: string; content: string; parentId?: string | null }): {
    session: SessionRecord
    node: TaskNode
  } {
    return this.createMapNode({
      sessionId: input.sessionId,
      parentId: input.parentId,
      content: input.content,
      mode: 'agent',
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

  /** Turn agent-marked tables into first-class result nodes linked from a task. */
  addArtifacts(parentId: string, artifacts: TableArtifact[]): TaskNode[] {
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
      outcome: `${artifact.rows.length} rows × ${artifact.columns.length} columns`,
      resultReadAt: null,
    }))
    this.data.nodes = [...this.data.nodes, ...nodes]
    const session = this.data.sessions.find((item) => item.id === parent.sessionId)
    if (session) session.updatedAt = now
    this.notify()
    return nodes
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
