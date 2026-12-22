import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import readline from 'node:readline'
import type { ApprovalRequest, ExternalChatSummary, ExternalModelSummary, TurnCost } from '../shared/types'

export interface HistoricalTurnCost extends TurnCost {
  prompt: string
  startedAt: string
  completedAt: string
}

export type DshNotificationHandler = (method: string, params: Record<string, any>) => void
export type DshApprovalHandler = (approval: ApprovalRequest) => void
export type DshExitHandler = (error: Error) => void

export interface DshBridgeOptions {
  bin?: string
  dshHome?: string
  cwd: string
  provider: string
  model: string
  effort?: string
  debug?: boolean
  /** Extra DSH loader patch applied after the profile layer. */
  patch?: string
}

interface PendingRequest {
  resolve: (value: any) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

interface PendingApproval {
  wireId: string | number
  approval: ApprovalRequest
}

/**
 * The official `dsh --profile sdk` runtime is a newline-delimited JSON-RPC
 * server over stdio. This is the entire transport, kept dependency-free on
 * purpose: no package internals are imported and no DSH profile is modified.
 */
export class DshBridge {
  private child: ChildProcessWithoutNullStreams | null = null
  private reader: readline.Interface | null = null
  private nextId = 1
  private pending = new Map<string, PendingRequest>()
  private approvals = new Map<string, PendingApproval>()
  private stderrTail = ''
  private ready = false
  private closing = false
  private exitNotified = false
  private serverName = ''

  onNotification: DshNotificationHandler = () => {}
  onApproval: DshApprovalHandler = () => {}
  onApprovalClosed: (id: string) => void = () => {}
  onExit: DshExitHandler = () => {}

  constructor(private readonly options: DshBridgeOptions) {}

  async start(timeoutMs = 35_000): Promise<void> {
    if (this.child) throw new Error('DSH bridge is already running.')
    const env = { ...process.env }
    if (this.options.dshHome) env.DSH_HOME = this.options.dshHome
    const child = spawn(
      this.options.bin ?? 'dsh',
      [
        '--profile',
        'sdk',
        ...(this.options.patch ? ['--patch', this.options.patch] : []),
      ],
      {
        cwd: this.options.cwd,
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    )
    this.child = child
    child.stdin.on('error', () => {})
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      this.stderrTail = `${this.stderrTail}${chunk}`.slice(-6_000)
      if (this.options.debug) process.stderr.write(`[dsh] ${chunk}`)
    })
    this.reader = readline.createInterface({ input: child.stdout })
    this.reader.on('line', (line) => this.handleLine(line))
    child.on('error', (error) => {
      const failure = new Error(`Could not start DSH: ${error.message}`)
      this.failAll(failure)
      this.notifyExit(failure)
    })
    child.on('exit', (code, signal) => {
      const detail = this.stderrTail.trim().split('\n').slice(-8).join('\n')
      const reason = this.closing
        ? 'DSH bridge closed.'
        : `DSH exited (${signal ?? `code ${code}`})${detail ? `: ${detail}` : '.'}`
      const failure = new Error(reason)
      this.failAll(failure)
      if (!this.closing) this.notifyExit(failure)
    })

    try {
      const info = await this.request<{ serverInfo?: { name?: unknown } }>(
        'initialize',
        {
          cwd: this.options.cwd,
          provider: this.options.provider,
          model: this.options.model,
          ...(this.options.effort ? { reasoningEffort: this.options.effort } : {}),
          approvalRequests: true,
        },
        timeoutMs,
      )
      this.serverName = String(info?.serverInfo?.name ?? '')
      this.ready = true
    } catch (error) {
      this.close()
      throw error
    }
  }

  get isReady(): boolean {
    return this.ready && this.child !== null && !this.closing
  }

  /** The Cohub bridge supports chat listing and importing existing chats. */
  get supportsChatImport(): boolean {
    return this.serverName === 'cohub-bridge'
  }

  /** The Cohub bridge supports choosing a model for future prompts. */
  get supportsModelSelection(): boolean {
    return this.serverName === 'cohub-bridge'
  }

  async listExternalModels(): Promise<ExternalModelSummary[]> {
    if (!this.supportsModelSelection) return []
    const result = await this.request<{ models?: ExternalModelSummary[] }>('model/list', {}, 60_000)
    return Array.isArray(result?.models) ? result.models : []
  }

  async listExternalChats(): Promise<ExternalChatSummary[]> {
    if (!this.supportsChatImport) return []
    const result = await this.request<{ sessions?: ExternalChatSummary[] }>(
      'session/listExternal',
      {},
      45_000,
    )
    return Array.isArray(result?.sessions) ? result.sessions : []
  }

  async importExternalChat(input: {
    cohubId: string
    title?: string
  }): Promise<{
    dshSessionId: string
    cohubId: string
    title: string
    source: { cohubId: string; title: string; turnId: string }
  }> {
    if (!this.supportsChatImport) {
      throw new Error('This runtime does not support importing existing chats.')
    }
    return this.request('session/import', input, 120_000)
  }

  private handleLine(line: string): void {
    let message: any
    try {
      message = JSON.parse(line)
    } catch {
      // SDK stdout is reserved for JSON-RPC. Anything else belongs in stderr.
      if (this.options.debug) console.error('[dsh bridge] non-JSON stdout:', line.slice(0, 300))
      return
    }

    if (message.method && message.id !== undefined) {
      // Server-to-client request. Approval is the only one we opt into.
      if (message.method === 'approval/request') {
        const params = message.params ?? {}
        const approval: ApprovalRequest = {
          id: randomUUID(),
          sessionId: String(params.sessionId ?? ''),
          toolName: String(params.toolName ?? 'tool'),
          reason: String(params.reason ?? 'Approval required by the DSH policy.'),
          createdAt: new Date().toISOString(),
        }
        this.approvals.set(approval.id, { wireId: message.id, approval })
        this.onApproval(approval)
        return
      }
      this.respond(message.id, undefined, {
        code: -32601,
        message: `Magichand does not handle ${String(message.method)}.`,
      })
      return
    }

    if (message.id && this.pending.has(message.id)) {
      const entry = this.pending.get(message.id)
      if (!entry) return
      clearTimeout(entry.timer)
      this.pending.delete(message.id)
      if (message.error) {
        entry.reject(
          new Error(
            `${message.error.message ?? 'DSH request failed'}${
              message.error.data ? ` (${JSON.stringify(message.error.data).slice(0, 400)})` : ''
            }`,
          ),
        )
      } else {
        entry.resolve(message.result ?? {})
      }
      return
    }

    if (message.method) {
      this.onNotification(message.method, message.params ?? {})
    }
  }

  private send(payload: unknown): void {
    const child = this.child
    if (!child || child.stdin.destroyed || this.closing) {
      throw new Error('DSH bridge is not connected.')
    }
    child.stdin.write(`${JSON.stringify(payload)}\n`)
  }

  private respond(id: string | number, result?: unknown, error?: { code: number; message: string }): void {
    try {
      this.send({ jsonrpc: '2.0', id, ...(error ? { error } : { result: result ?? {} }) })
    } catch {
      // The connection died while a server request was in flight.
    }
  }

  request<T = any>(method: string, params: unknown, timeoutMs = 90_000): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (this.closing && method !== 'shutdown') {
        reject(new Error('DSH bridge is closing.'))
        return
      }
      const id = String(this.nextId++)
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`DSH request "${method}" timed out after ${Math.round(timeoutMs / 1000)}s.`))
      }, timeoutMs)
      this.pending.set(id, {
        resolve: resolve as (value: any) => void,
        reject,
        timer,
      })
      try {
        this.send({ jsonrpc: '2.0', id, method, params })
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  async prompt(
    sessionId: string,
    prompt: string,
    options: { forkFromSessionId?: string; model?: string; provider?: string } = {},
  ): Promise<{ messageId: string }> {
    const result = await this.request<{ messageId: string }>('session/prompt', {
      sessionId,
      contentBlocks: [{ type: 'text', text: prompt }],
      // Only the Cohub bridge understands these hints; the real DSH SDK does
      // not receive unknown params.
      ...(this.serverName === 'cohub-bridge'
        ? {
            ...(options.forkFromSessionId ? { forkFromSessionId: options.forkFromSessionId } : {}),
            ...(options.model ? { model: options.model } : {}),
            ...(options.provider ? { provider: options.provider } : {}),
          }
        : {}),
    })
    return result
  }

  async resume(sessionId: string): Promise<HistoricalTurnCost[]> {
    const result = await this.request<{ costs?: HistoricalTurnCost[] }>('session/resume', { sessionId }, 45_000)
    return this.serverName === 'cohub-bridge' && Array.isArray(result?.costs) ? result.costs : []
  }

  decideApproval(id: string, decision: 'allowed-once' | 'rejected' | 'cancelled'): boolean {
    const entry = this.approvals.get(id)
    if (!entry) return false
    this.approvals.delete(id)
    this.respond(entry.wireId, { outcome: decision })
    return true
  }

  private failAll(error: Error): void {
    this.ready = false
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer)
      entry.reject(error)
    }
    this.pending.clear()
    for (const id of [...this.approvals.keys()]) {
      this.approvals.delete(id)
      this.onApprovalClosed(id)
    }
  }

  private notifyExit(error: Error): void {
    if (this.exitNotified || this.closing) return
    this.exitNotified = true
    this.onExit(error)
  }

  close(): void {
    if (this.closing) return
    this.closing = true
    this.ready = false
    const child = this.child
    this.reader?.close()
    this.child = null
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer)
      entry.reject(new Error('DSH bridge closed.'))
    }
    this.pending.clear()
    if (child && !child.killed) {
      try {
        child.stdin.write(
          `${JSON.stringify({ jsonrpc: '2.0', id: `close-${this.nextId++}`, method: 'shutdown', params: {} })}\n`,
        )
      } catch {
        // Ignore a closed writer.
      }
      setTimeout(() => {
        if (!child.killed) child.kill('SIGTERM')
      }, 750).unref()
    }
  }
}
