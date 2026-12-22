export type TaskStatus = 'queued' | 'running' | 'done' | 'error' | 'cancelled'

export type TaskNodeKind = 'task' | 'note' | 'thought' | 'artifact'
export type TaskNodeAuthor = 'human' | 'agent'

export interface TableArtifact {
  kind: 'table'
  title: string
  columns: string[]
  rows: string[][]
}

/** A standalone link/file result node that the map can open directly. */
export interface LinkArtifact {
  kind: 'link'
  title: string
  /** External http(s) URL or a workspace file path such as /workspace/report.html. */
  url: string
  description?: string
}

export type NodeArtifact = TableArtifact | LinkArtifact

/** A file uploaded as reference material for a task or note. */
export interface ReferenceFile {
  id: string
  name: string
  /** Absolute local path the agent can read and the UI can preview. */
  path: string
  size: number
  mime: string
  uploadedAt: string
}

export type TodoStatus = 'pending' | 'in_progress' | 'completed'

export interface TodoItem {
  content: string
  status: TodoStatus
}

export interface TaskActivity {
  id: string
  kind: 'tool' | 'step' | 'status'
  name: string
  detail?: string
  /** Why the agent took this step, taken from its reasoning or active todo. */
  reason?: string
  at: string
}

export interface TurnCost {
  turnId: string
  /** Model usage in USD, not an account balance or media-generation charge. */
  usd: number
}

export interface TaskNode {
  id: string
  sessionId: string
  parentId: string | null
  title: string
  prompt: string
  status: TaskStatus
  result: string
  error: string | null
  createdAt: string
  updatedAt: string
  startedAt: string | null
  completedAt: string | null
  dshMessageId: string | null
  finishReason: string | null
  durationMs: number | null
  todos: TodoItem[]
  activity: TaskActivity[]
  /** Missing on state written before the map model existed; treat as `task`. */
  kind?: TaskNodeKind
  author?: TaskNodeAuthor
  /** Model-generated summaries. The raw prompt/result remain available. */
  summary?: string
  outcome?: string
  artifact?: NodeArtifact
  /** Reference files uploaded with this node's prompt. */
  references?: ReferenceFile[]
  /** Model sent with this run, independent of later Runtime selections. */
  execModel?: string
  /** Settled turns for this node, including retries and continuations. */
  turnCosts?: TurnCost[]
  /** DSH session this node actually runs in. Forked nodes use a separate session. */
  execDshSessionId?: string | null
  /** True when the node runs in an inherited fork session instead of the tree's main session. */
  forked?: boolean
  /** True when the user edited the input after the last agent evaluation. */
  needsReevaluation?: boolean
  /**
   * True while a queued node should continue from preserved progress and its
   * previous execution session after a server restart instead of starting over.
   */
  resumeRequested?: boolean
  /**
   * Why a queued node is resuming: after a server restart (default) or after
   * the user explicitly stopped it. Controls the continuation prompt wording.
   */
  resumeReason?: 'restart' | 'stopped'
  /** Increments each time the same node is re-queued for a newer input. */
  inputRevision?: number
  /**
   * When the agent last responded or showed activity during a run. Used to
   * display working time and the freshness of the latest response.
   */
  lastResponseAt?: string | null
  /**
   * When the human opened this node after its latest result arrived.
   * `null` means a fresh result has not been read yet; missing means the node
   * predates read tracking (or has no result) and is treated as read.
   */
  resultReadAt?: string | null
}

export interface SessionRecord {
  id: string
  dshSessionId: string
  title: string
  createdAt: string
  updatedAt: string
  /** Set when the tree is archived. Archived trees are hidden from the active forest. */
  archivedAt?: string | null
  /**
   * "Always allow" approval rules for this tree, keyed by tool and permission
   * scope. Matching DSH approval requests are answered automatically.
   */
  autoApprovals?: string[]
}

export interface ApprovalRequest {
  id: string
  sessionId: string
  toolName: string
  reason: string
  createdAt: string
}

export type RuntimeMode = 'live' | 'demo'

export type RuntimeStatus = 'starting' | 'ready' | 'offline' | 'error'

export interface RuntimeInfo {
  mode: RuntimeMode
  status: RuntimeStatus
  label: string
  error: string | null
  provider: string
  model: string
  cwd: string
  pendingApprovals: ApprovalRequest[]
}

export interface ForestState {
  sessions: SessionRecord[]
  nodes: TaskNode[]
  runtime: RuntimeInfo
  revision: number
}

export interface CreateTaskRequest {
  prompt: string
  mode: 'inherit' | 'new'
  sessionId?: string | null
  references?: ReferenceFile[]
}

export interface CreateTaskResponse {
  session: SessionRecord
  node: TaskNode
  state: ForestState
}

export interface CreateNoteRequest {
  sessionId: string
  content: string
  /** Explicit parent attachment for mind-map branches. Omit to append to the current tip. */
  parentId?: string | null
  references?: ReferenceFile[]
}

export interface CreateNoteResponse {
  node: TaskNode
  state: ForestState
}

export type NodeCreateMode = 'thought' | 'agent'

export interface CreateNodeRequest {
  sessionId?: string | null
  parentId?: string | null
  content: string
  mode: NodeCreateMode
}

export interface CreateNodeResponse {
  node: TaskNode
  state: ForestState
}

export interface UpdateNodeRequest {
  content: string
  /** Re-run the node with the revised input (or ask the agent about an edited thought). */
  reevaluate?: boolean
}

export interface UpdateNodeResponse {
  node: TaskNode
  state: ForestState
}

export interface DeleteNodeResponse {
  removedIds: string[]
  /** Direct children that survived and were reattached to the deleted node's parent. */
  reparentedIds: string[]
  state: ForestState
}

export interface SessionUpdateResponse {
  session: SessionRecord
  state: ForestState
}

export interface CreateSessionRequest {
  title?: string
}

export interface CreateSessionResponse {
  session: SessionRecord
  state: ForestState
}

/** A Cohub chat offered by the bridge as a source for a forked tree. */
export interface ExternalChatSummary {
  id: string
  title: string
  updatedAt?: string | null
  active?: boolean
}

export interface ExternalChatList {
  supported: boolean
  sessions: ExternalChatSummary[]
}

export interface ImportSessionRequest {
  /** A Cohub chat id or a cohub.live session URL. */
  chat: string
  title?: string
}

export interface ImportSessionResponse {
  session: SessionRecord
  state: ForestState
}

/** One model offered by a Cohub / platform adapter. */
export interface ExternalModelSummary {
  id: string
  provider: string
  name?: string
  contextWindow?: number
  reasoning?: boolean
  input?: string[]
  cost?: Record<string, number | null>
}

export interface ModelPreset {
  id: string
  label: string
  hint: string
  provider: string
  model: string
}

export interface ModelSettingsResponse {
  supported: boolean
  provider: string
  model: string
  presets: ModelPreset[]
  models: ExternalModelSummary[]
}

export interface ModelSelectionResponse {
  provider: string
  model: string
  state: ForestState
}
