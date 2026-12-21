import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

const script = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'scripts',
  'read-context.mjs',
)
const dirs: string[] = []

function setupStore(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'magichand-read-context-'))
  dirs.push(dir)
  const longTail = 'END-OF-LONG-RESULT'
  fs.writeFileSync(
    path.join(dir, 'state.live.json'),
    JSON.stringify({
      sessions: [{ id: 'sess_1', dshSessionId: 'session-main', title: 'Project' }],
      nodes: [
        {
          id: 'task_context_1',
          sessionId: 'sess_1',
          parentId: null,
          title: 'Investigate issue',
          prompt: 'Read the failing code carefully',
          status: 'done',
          result: `${'x'.repeat(5000)} ${longTail}`,
          outcome: 'Found the cause',
          error: null,
          todos: [{ content: 'check logs', status: 'completed' }],
          activity: [{ id: '1', kind: 'tool', name: 'bash', detail: 'npm test', at: '2026-01-01T00:00:00.000Z' }],
          execDshSessionId: 'session-fork-1',
          forked: true,
          kind: 'task',
        },
      ],
    }),
    'utf8',
  )
  fs.writeFileSync(
    path.join(dir, 'cohub-session-map.json'),
    JSON.stringify({
      'session-fork-1': { cohubId: 'chat-fork-1', title: 'Sibling chat' },
    }),
    'utf8',
  )
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('read-context helper', () => {
  it('prints the full untruncated result, chat id and todo state', () => {
    const dir = setupStore()
    const output = execFileSync(
      process.execPath,
      [script, '--store', dir, 'task_context_1'],
      { encoding: 'utf8' },
    )
    expect(output).toContain('# Node context: task_context_1')
    expect(output).toContain('END-OF-LONG-RESULT')
    expect(output).toContain('chat-fork-1')
    expect(output).toContain('cohub spaces sessions turns ls chat-fork-1 --json')
    expect(output).toContain('- [completed] check logs')
    expect(output).toContain('Found the cause')
    expect(output).toContain('Read the failing code carefully')
  })

  it('supports a unique id prefix and --json output', () => {
    const dir = setupStore()
    const output = execFileSync(
      process.execPath,
      [script, '--store', dir, '--json', 'task_context'],
      { encoding: 'utf8' },
    )
    const parsed = JSON.parse(output)
    expect(parsed.node.id).toBe('task_context_1')
    expect(parsed.chat).toMatchObject({
      dshSessionId: 'session-fork-1',
      cohubId: 'chat-fork-1',
    })
    expect(parsed.boardPath).toBe(path.join(dir, 'boards', 'sess_1.md'))
  })
})
