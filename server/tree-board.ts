import fs from 'node:fs'
import path from 'node:path'
import type { SessionRecord, TaskNode } from '../shared/types'
import { isPrintedNote } from '../shared/node-kind'
import { clip, stripMarkdown } from '../shared/title'
import { readCohubIdentity, type CohubChatEntry } from './cohub-identity'
import { readContextCommand } from './context-command'

function kindOf(node: TaskNode): TaskNode['kind'] {
  return node.kind ?? 'task'
}

export function boardPathFor(storeDir: string, sessionId: string): string {
  return path.join(storeDir, 'boards', `${sessionId}.md`)
}

function nodeBlock(node: TaskNode, chats: Record<string, CohubChatEntry>): string[] {
  const kind = kindOf(node)
  const label = isPrintedNote(node) ? 'printed note' : kind
  const lines: string[] = []
  const forkNote = node.forked ? ' · fork session' : ''
  lines.push(
    `### [${label} · ${node.status}${forkNote}] ${stripMarkdown(node.title || node.prompt || node.id)}`,
  )
  lines.push(
    `- id: \`${node.id}\` · parent: ${node.parentId ? `\`${node.parentId}\`` : 'root'} · exec: \`${node.execDshSessionId || '(pending)'}\``,
  )
  const chat = node.execDshSessionId ? chats[node.execDshSessionId] : undefined
  lines.push(
    `- chat: ${chat ? `\`${chat.cohubId}\`${chat.title ? ` — ${clip(stripMarkdown(chat.title), 80)}` : ''}` : '(not mapped yet)'}`,
  )
  if (node.summary) lines.push(`- intent: ${stripMarkdown(node.summary)}`)
  if (kind === 'thought' || kind === 'note') {
    lines.push(`- content: ${stripMarkdown(node.prompt)}`)
  } else {
    lines.push(`- prompt: ${clip(stripMarkdown(node.prompt), 1200)}`)
  }
  if (node.outcome) lines.push(`- outcome: ${clip(stripMarkdown(node.outcome), 800)}`)
  if (node.error) lines.push(`- error: ${clip(stripMarkdown(node.error), 400)}`)
  if (node.result) {
    const result = stripMarkdown(node.result.replace(/\[Result node:[^\]]*\]/g, ' '))
    if (result.trim()) {
      lines.push('- result (may be partial while running):')
      lines.push('')
      lines.push(clip(result.trim(), 3000))
      lines.push('')
    }
  }
  if (node.artifact) {
    const artifact = node.artifact
    if (artifact.kind === 'link') {
      lines.push(`- result link: ${stripMarkdown(artifact.title)} — ${artifact.url}`)
      if (artifact.description) lines.push(`  - description: ${clip(stripMarkdown(artifact.description), 240)}`)
    } else {
      lines.push(
        `- result table: ${stripMarkdown(artifact.title)} (${artifact.rows.length} × ${artifact.columns.length})`,
      )
      lines.push(`  - columns: ${artifact.columns.map((column) => stripMarkdown(column)).join(' | ')}`)
      for (const row of artifact.rows.slice(0, 12)) {
        lines.push(`  - ${row.map((cell) => clip(stripMarkdown(cell), 120)).join(' | ')}`)
      }
    }
  }
  if (node.references && node.references.length > 0) {
    lines.push('- reference files:')
    for (const ref of node.references) {
      lines.push(`  - ${stripMarkdown(ref.name)} — ${ref.path}`)
    }
  }
  const todos = node.todos.filter((todo) => todo.content)
  if (todos.length > 0) {
    lines.push('- todos:')
    for (const todo of todos) lines.push(`  - [${todo.status}] ${clip(todo.content, 200)}`)
  }
  const activity = node.activity.slice(-5)
  if (activity.length > 0) {
    lines.push('- recent activity:')
    for (const entry of activity) {
      const detail = entry.detail ? `: ${clip(stripMarkdown(entry.detail), 200)}` : ''
      const reason = entry.reason ? ` — why: ${clip(stripMarkdown(entry.reason), 160)}` : ''
      lines.push(`  - ${entry.name}${detail}${reason}`)
    }
  }
  return lines
}

/**
 * A shared Markdown snapshot of one Magic Hand tree, written under the store
 * directory so every Cohub/DSH chat working in the same workspace can read the
 * current statuses, partial results and sibling activity on demand instead of
 * receiving a stale prompt snapshot on every turn.
 */
export interface TreeBoardOptions {
  chats?: Record<string, CohubChatEntry>
  storeDir?: string
  helperPath?: string
}

export function renderTreeBoard(
  session: SessionRecord,
  nodes: TaskNode[],
  options: TreeBoardOptions = {},
): string {
  const updated = new Date().toISOString()
  const active = nodes.filter((node) => node.status === 'running' || node.status === 'queued')
  const chats = options.chats ?? {}
  const lines: string[] = [
    `# Tree board: ${stripMarkdown(session.title)}`,
    '',
    `- tree (Magic Hand session): \`${session.id}\``,
    `- main DSH / Cohub session: \`${session.dshSessionId}\``,
    `- updated: ${updated}`,
    `- nodes: ${nodes.length} total, ${active.length} active`,
    '',
    'This file is refreshed whenever the tree changes. Read it to coordinate with other tasks in the same tree: it lists every node, current status, partial results while a task is still running, full outcomes, todos and recent tool activity.',
    '',
  ]
  if (options.storeDir && options.helperPath) {
    lines.push(
      'Need more than this summary? Pull only what you need:',
      `- Full node context (prompt, full result, todos, activity) via the workspace helper: \`${readContextCommand(options.storeDir, options.helperPath)}\``,
      '- Another node\'s Cohub conversation turns via its `chat` id: `cohub spaces sessions turns ls <chatId> --json`',
      '',
    )
  }
  if (active.length > 0) {
    lines.push('## Active tasks right now', '')
    for (const node of active) {
      const last = node.activity.at(-1)
      const progress = last
        ? ` — working: ${last.name}${last.detail ? ` · ${clip(stripMarkdown(last.detail), 160)}` : ''}`
        : ''
      lines.push(
        `- [${kindOf(node)} · ${node.status}] ${clip(stripMarkdown(node.summary || node.title), 120)}${progress}`,
      )
      lines.push(`  - prompt: ${clip(stripMarkdown(node.prompt), 500)}`)
      const partial = clip(stripMarkdown(node.result || ''), 600)
      if (partial.trim()) lines.push(`  - partial result: ${partial}`)
    }
    lines.push('')
  }
  lines.push('## All nodes', '')
  for (const node of nodes) {
    lines.push(...nodeBlock(node, chats), '')
  }
  return `${lines.join('\n').trimEnd()}\n`
}

export interface WriteTreeBoardsOptions {
  chats?: Record<string, CohubChatEntry>
  helperPath?: string
}

export function writeTreeBoards(
  storeDir: string,
  sessions: SessionRecord[],
  nodes: TaskNode[],
  options: WriteTreeBoardsOptions = {},
): void {
  const dir = path.join(storeDir, 'boards')
  try {
    fs.mkdirSync(dir, { recursive: true })
    const chats =
      options.chats ?? readCohubIdentity(storeDir, { mode: 'live' }).chats
    for (const session of sessions) {
      if (session.archivedAt) continue
      const list = nodes.filter((node) => node.sessionId === session.id)
      const file = path.join(dir, `${session.id}.md`)
      const temp = `${file}.${process.pid}.tmp`
      fs.writeFileSync(
        temp,
        renderTreeBoard(session, list, {
          chats,
          storeDir,
          helperPath: options.helperPath,
        }),
      )
      fs.renameSync(temp, file)
    }
  } catch (error) {
    console.error('[magichand] could not write tree boards:', error)
  }
}
